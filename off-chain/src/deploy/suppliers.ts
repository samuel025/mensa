import type { PartEntry, UTxO } from "@meshsdk/core";

import { type Desk } from "../desk.js";
import { deployReferenceParts } from "../deskParts.js";
import { supplierChangeParts, supplierDiff, type SupplierDiff, withSuppliers } from "../supplierChange.js";
import { currentWalletUtxo } from "./chain.js";
import { datumScriptHashes, readDeskState } from "./build.js";
import { type DeploymentRecord, loadDeployment, type OutRef } from "./record.js";

// Changing the supplier list of a deployed desk, end to end, without a command
// line. A change is two admin transactions: (1) swap the allow-list script in
// the wallet, (2) publish the new script as a reference output so payments can
// use it. The result is a `SupplierVersion`. The deployment record stays as it
// was deployed; a version is applied on top of it, and only after it has been
// checked against the script hashes the wallet lists on chain.

type Reader = Parameters<typeof currentWalletUtxo>[0];

/** Builds an unsigned transaction for `parts`, `payer` paying and taking change. */
export type BuildTx = (parts: PartEntry[], payer: { address: string; utxos: UTxO[] }) => Promise<string>;

export type SupplierVersion = {
  suppliers: string[];
  /** Hash of the allow-list script for `suppliers`. */
  recipientsHash: string;
  /** The reference output that holds that script. */
  ref: OutRef;
  createdAt?: string;
};

/** The suppliers a record says the desk pays. */
export const suppliersOf = (record: DeploymentRecord): string[] => record.desk.config.suppliers;

/** The record with `version` applied. Throws if the version's own hash does not follow from its list. */
export function applySupplierVersion(record: DeploymentRecord, version: SupplierVersion): DeploymentRecord {
  const desk = withSuppliers(loadDeployment(record).desk, version.suppliers);
  if (desk.hashes.recipients !== version.recipientsHash) {
    throw new Error("the supplier list does not produce the script hash it claims");
  }
  const references = {
    ...record.references,
    desk: record.references.desk.map((r, i) =>
      i === 0 ? { reference: version.ref, scriptHash: desk.hashes.recipients, version: "V3" as const } : r,
    ),
  };
  return {
    ...record,
    desk: { config: { ...desk.config, suppliers: [...new Set(version.suppliers)] }, hashes: desk.hashes },
    references,
  };
}

export type LiveDesk = {
  record: DeploymentRecord;
  /** The version in force, or null when the record as deployed is. */
  version: SupplierVersion | null;
  /** True when what is in force matches the script hashes the wallet lists on chain. */
  verified: boolean;
};

/**
 * The desk as it stands on chain. `versions` come from anywhere (a backend, a
 * file) and are not trusted: the newest one whose allow-list hash the wallet
 * datum actually lists wins; otherwise the record as deployed, if that still
 * matches. A junk or outdated entry can never redirect a payment.
 */
export function resolveLiveDesk(record: DeploymentRecord, versions: SupplierVersion[], walletUtxo: UTxO): LiveDesk {
  const listed = new Set(datumScriptHashes(walletUtxo));
  for (const v of versions) {
    if (!listed.has(v.recipientsHash)) continue;
    try {
      return { record: applySupplierVersion(record, v), version: v, verified: true };
    } catch {
      // a version that does not hold together is skipped
    }
  }
  return { record, version: null, verified: listed.has(record.desk.hashes.recipients) };
}

export type SupplierChangeInput = {
  /** The desk as it stands now (after `resolveLiveDesk`). */
  record: DeploymentRecord;
  provider: Reader;
  build: BuildTx;
  /** The admin's address and UTxOs: the admin key authorises the change and pays for it. */
  admin: { address: string; utxos: UTxO[] };
  suppliers: string[];
};

export type PlannedChange = {
  tx: string;
  diff: SupplierDiff;
  newRecipientsHash: string;
  oldRecipientsHash: string;
};

/** The allow-list script hash a given supplier list would produce, for checking a wallet's datum against. */
export function recipientsHashFor(record: DeploymentRecord, suppliers: string[]): string {
  return withSuppliers(loadDeployment(record).desk, suppliers).hashes.recipients;
}

/** Step 1: the admin's transaction that swaps the allow-list script. */
export async function buildSupplierChange(input: SupplierChangeInput): Promise<PlannedChange> {
  const { record } = input;
  const loaded = loadDeployment(record);
  const walletUtxo = await currentWalletUtxo(input.provider, record);
  const newDesk = withSuppliers(loaded.desk, input.suppliers);
  const parts = supplierChangeParts({
    wallet: loaded.wallet,
    oldDesk: loaded.desk,
    newDesk,
    walletUtxo,
    currentState: readDeskState(loaded.desk, walletUtxo),
    admin: { kind: "key", hash: record.roles.admin.keyHash },
  });
  return {
    tx: await input.build(parts, input.admin),
    diff: supplierDiff(record.desk.config.suppliers, [...new Set(input.suppliers)]),
    newRecipientsHash: newDesk.hashes.recipients,
    oldRecipientsHash: loaded.desk.hashes.recipients,
  };
}

/** Step 2: publish the new allow-list script as a reference output at the record's reference address. */
export async function buildRecipientsReference(input: Omit<SupplierChangeInput, "provider">): Promise<{ tx: string; recipientsHash: string; script: Desk["scripts"]["recipients"] }> {
  const loaded = loadDeployment(input.record);
  const newDesk = withSuppliers(loaded.desk, input.suppliers);
  const tx = await input.build(deployReferenceParts([newDesk.scripts.recipients], input.record.roles.refHolder.address), input.admin);
  return { tx, recipientsHash: newDesk.hashes.recipients, script: newDesk.scripts.recipients };
}

/** The reference output of `tx` that holds the script, found by its address. */
export async function findReferenceOutput(provider: Reader, txHash: string, record: DeploymentRecord): Promise<OutRef> {
  const out = (await provider.fetchUTxOs(txHash)).find((u) => u.output.address === record.roles.refHolder.address);
  if (!out) throw new Error("the reference output was not found in the transaction");
  return { txHash, outputIndex: out.input.outputIndex };
}

