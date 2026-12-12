import { walletDatumToData } from "@contracts-library/meshjs";
import type { PartEntry, UTxO } from "@meshsdk/core";

import { rulesChangeProblems } from "../adminCheck.js";

import type { AdminSigning } from "../adminPolicy.js";
import { deskDatum, type Desk, type DeskState } from "../desk.js";
import { deployReferenceParts } from "../deskParts.js";
import {
  changedRules,
  type Limits,
  limitsOfConfig,
  RULE_KEYS,
  type RuleKey,
  ruleKeysOf,
  scriptOf,
  rulesChangeParts,
  stateAfterChange,
  type RulesChange,
  supplierDiff,
  type SupplierDiff,
  withChanges,
} from "../supplierChange.js";
import { currentWalletUtxo } from "./chain.js";
import { datumScriptHashes, readDeskState } from "./build.js";
import { type DeploymentRecord, loadDeployment, type OutRef } from "./record.js";

// Changing a deployed desk's rules (supplier list, spending limits) end to end,
// without a command line. A change is two admin transactions: (1) swap the
// changed rule scripts in the wallet, (2) publish the new scripts as reference
// outputs so payments can use them. The result is a `DeskVersion`: the complete
// state of the desk after the change. The deployment record stays as it was
// deployed; a version is applied on top of it, and only after it has been
// checked against the script hashes the wallet lists on chain.

type Reader = Parameters<typeof currentWalletUtxo>[0];

/** Builds an unsigned transaction for `parts`, `payer` paying and taking change. */
export type BuildTx = (parts: PartEntry[], payer: { address: string; utxos: UTxO[] }) => Promise<string>;

export type DeskVersion = {
  suppliers: string[];
  limits: Limits;
  /** The approvers' addresses in the recipient rule; absent means the ones deployed. */
  payers?: string[];
  /** The cap script the token cap replaced, when it did; part of what its hash is built from. */
  tokenPrevious?: string;
  /** The same for the second currency's cap. */
  tokenPrevious2?: string;
  /** Every rule script hash after the change. */
  hashes: Desk["hashes"];
  /** The reference output holding each rule's script. */
  refs: Partial<Record<RuleKey, OutRef>>;
  createdAt?: string;
};

export { RULE_KEYS, type Limits, type RuleKey, type RulesChange };

/** The suppliers a record says the desk pays. */
export const suppliersOf = (record: DeploymentRecord): string[] => record.desk.config.suppliers;
export const limitsOf = (record: DeploymentRecord): Limits => limitsOfConfig(record.desk.config);

/** The record with `version` applied. Throws if the version's own hashes do not follow from its contents. */
export function applyDeskVersion(record: DeploymentRecord, version: DeskVersion): DeploymentRecord {
  const desk = withChanges(loadDeployment(record).desk, {
    suppliers: version.suppliers,
    limits: version.limits,
    payers: version.payers,
    tokenPrevious: version.tokenPrevious ?? null,
    ...(record.desk.config.moreCurrencies ? { tokenPrevious2: version.tokenPrevious2 ?? null } : {}),
  });
  for (const k of ruleKeysOf(desk)) {
    if (desk.hashes[k] !== version.hashes[k]) throw new Error(`the version does not produce the ${k} script hash it claims`);
    if (!version.refs[k]) throw new Error(`the version has no reference for ${k}`);
  }
  return {
    ...record,
    desk: { config: { ...desk.config, suppliers: [...new Set(version.suppliers)] }, hashes: desk.hashes },
    references: {
      ...record.references,
      desk: ruleKeysOf(desk).map((k) => ({ reference: version.refs[k]!, scriptHash: desk.hashes[k], version: "V3" as const })),
    },
  };
}

export type LiveDesk = {
  record: DeploymentRecord;
  /** The version in force, or null when the record as deployed is. */
  version: DeskVersion | null;
  /** True when what is in force matches the script hashes the wallet lists on chain. */
  verified: boolean;
};

/**
 * The desk as it stands on chain. `versions` come from anywhere (a backend, a
 * file) and are not trusted: the newest one whose six script hashes the wallet
 * datum actually lists wins; otherwise the record as deployed, if that still
 * matches. A junk or outdated entry can never redirect a payment.
 */
export function resolveLiveDesk(record: DeploymentRecord, versions: DeskVersion[], walletUtxo: UTxO): LiveDesk {
  const listed = new Set(datumScriptHashes(walletUtxo));
  const rules = ruleKeysOf(loadDeployment(record).desk);
  for (const v of versions) {
    if (!rules.every((k) => listed.has(v.hashes[k]))) continue;
    try {
      return { record: applyDeskVersion(record, v), version: v, verified: true };
    } catch {
      // a version that does not hold together is skipped
    }
  }
  return { record, version: null, verified: rules.every((k) => listed.has(record.desk.hashes[k])) };
}

/** What a change would do, without touching the chain: for the screen to preview and for tests. */
export function previewChange(record: DeploymentRecord, change: RulesChange) {
  const oldDesk = loadDeployment(record).desk;
  const newDesk = withChanges(oldDesk, change);
  return {
    newDesk,
    changed: changedRules(oldDesk, newDesk),
    newHashes: newDesk.hashes,
    supplierDiff: supplierDiff(record.desk.config.suppliers, newDesk.config.suppliers),
  };
}

export type RulesChangeInput = {
  /** The desk as it stands now (after `resolveLiveDesk`). */
  record: DeploymentRecord;
  provider: Reader;
  build: BuildTx;
  /** The admin's address and UTxOs: the admin key authorises the change and pays for it. */
  admin: { address: string; utxos: UTxO[] };
  /** For a shared administrator: who will sign this change. */
  signing?: AdminSigning;
} & RulesChange;

export type PlannedChange = {
  tx: string;
  changed: RuleKey[];
  newHashes: Desk["hashes"];
  supplierDiff: SupplierDiff;
};

/** Step 1: the admin's transaction that swaps every changed rule script. */
export async function buildRulesChange(input: RulesChangeInput): Promise<PlannedChange> {
  const { record } = input;
  const loaded = loadDeployment(record);
  const walletUtxo = await currentWalletUtxo(input.provider, record);
  const preview = previewChange(record, input);
  const parts = rulesChangeParts({
    wallet: loaded.wallet,
    oldDesk: loaded.desk,
    newDesk: preview.newDesk,
    walletUtxo,
    currentState: readDeskState(loaded.desk, walletUtxo) as DeskState,
    admin: record.roles.admin,
    signing: input.signing,
    networkId: record.networkId,
  });
  return { tx: await input.build(parts, input.admin), changed: preview.changed, newHashes: preview.newHashes, supplierDiff: preview.supplierDiff };
}

/**
 * Problems with co-signing a proposed rules change, worked out from the record,
 * the chain and the transaction's own bytes. Empty means it does what
 * `previewChange` says and nothing else.
 */
export async function checkRulesProposal(input: {
  record: DeploymentRecord;
  provider: Reader & { fetchUTxOs(txHash: string): Promise<UTxO[]> };
  change: RulesChange;
  tx: string;
  /** The key about to sign. */
  me: string;
}): Promise<string[]> {
  const { record } = input;
  const admin = record.roles.admin.shared;
  if (!admin) return ["This desk has a single administrator; there is nothing to co-sign."];
  // Only what the screen can describe. Other fields of a change pick which script
  // a new cap takes its count from, which could give the day's spending back.
  const describable = (o: object, keys: string[]) => Object.keys(o).every((k) => keys.includes(k));
  if (!describable(input.change, ["suppliers", "limits", "payers"]) || !describable(input.change.limits ?? {}, ["tokenMax", "tokenMax2", "adaMax", "maxFee"])) {
    return ["The change sets something this screen cannot show you."];
  }
  const loaded = loadDeployment(record);
  const { newDesk, changed } = previewChange(record, input.change);
  if (changed.length === 0) return ["The described change changes nothing."];
  const walletUtxo = await currentWalletUtxo(input.provider, record);
  const current = readDeskState(loaded.desk, walletUtxo) as DeskState;
  return rulesChangeProblems({
    tx: input.tx,
    admin,
    networkId: record.networkId,
    walletUtxo,
    expectedDatum: walletDatumToData(deskDatum(newDesk, stateAfterChange(loaded.desk, newDesk, current))),
    removed: changed.map((k) => loaded.desk.hashes[k]!),
    added: changed.map((k) => newDesk.hashes[k]!),
    me: input.me,
    resolveInput: async (ref) => (await input.provider.fetchUTxOs(ref.txHash)).find((u) => u.input.outputIndex === ref.outputIndex),
  });
}

/** Step 2: publish the changed scripts as reference outputs, one transaction, at the record's reference address. */
export async function buildRulesReferences(input: Omit<RulesChangeInput, "provider">): Promise<{ tx: string; changed: RuleKey[] }> {
  const { newDesk, changed } = previewChange(input.record, input);
  const tx = await input.build(
    deployReferenceParts(
      changed.map((k) => scriptOf(newDesk, k)),
      input.record.roles.refHolder.address,
    ),
    input.admin,
  );
  return { tx, changed };
}

/** The reference outputs of `tx` at the reference address, in the order the scripts were published. */
export async function findReferenceOutputs(provider: Reader, txHash: string, record: DeploymentRecord, count: number): Promise<OutRef[]> {
  const outs = (await provider.fetchUTxOs(txHash))
    .filter((u) => u.output.address === record.roles.refHolder.address)
    .map((u) => u.input.outputIndex)
    .sort((a, b) => a - b);
  if (outs.length !== count) throw new Error(`expected ${count} reference output(s) in the transaction, found ${outs.length}`);
  return outs.map((outputIndex) => ({ txHash, outputIndex }));
}

/** The complete version after a change: new references for the changed scripts, the current ones for the rest. */
export function versionAfter(record: DeploymentRecord, change: RulesChange, changed: RuleKey[], newRefs: OutRef[]): DeskVersion {
  const { newDesk } = previewChange(record, change);
  const refs = Object.fromEntries(
    ruleKeysOf(newDesk).map((k, i) => {
      const at = changed.indexOf(k);
      return [k, at >= 0 ? newRefs[at] : record.references.desk[i].reference];
    }),
  ) as Partial<Record<RuleKey, OutRef>>;
  return {
    suppliers: [...new Set(newDesk.config.suppliers)],
    limits: limitsOfConfig(newDesk.config),
    payers: [...new Set(newDesk.config.payerAddresses)],
    tokenPrevious: newDesk.config.tokenCap.previous,
    ...(newDesk.config.moreCurrencies?.[0]?.tokenCap.previous ? { tokenPrevious2: newDesk.config.moreCurrencies[0].tokenCap.previous } : {}),
    hashes: newDesk.hashes,
    refs,
  };
}
