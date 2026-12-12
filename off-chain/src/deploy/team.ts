import { applyParts, proposalTiming, proposeParts, settingsDatumToData, type SettingsDatum, walletConfigToData, walletDatumToData } from "@contracts-library/meshjs";
import { deserializeAddress, type PartEntry, type UTxO } from "@meshsdk/core";

import { teamProblemsIn } from "../adminCheck.js";
import { adminAuthorizer, adminCredential, adminParts, type AdminSigning } from "../adminPolicy.js";
import { deskDatum } from "../desk.js";
import { rulesChangeParts, stateAfterChange } from "../supplierChange.js";
import { readDeskState } from "./build.js";
import { currentSettingsUtxo, currentWalletUtxo } from "./chain.js";
import { type DeploymentRecord, loadDeployment } from "./record.js";
import { decodeSettings, type SettingsState, type Team } from "./settingsDatum.js";
import { type BuildTx, previewChange, type RuleKey } from "./versions.js";

// Changing who approves payments. The Settings contract makes this two steps:
// the administrator announces the new team, and after the desk's delay applies
// it. Payments keep needing the old team until then. An announced change that is
// never applied has no effect, and a later announcement replaces it.

export { decodeSettings, type SettingsState, type Team };

type Reader = Parameters<typeof currentSettingsUtxo>[0];

/** How long the transaction announcing a change stays valid: signing has to happen inside it. */
export const PROPOSE_TTL_MS = 10 * 60_000;
/** Longer when other administrators have to sign. The delay counts from the end of this window. */
export const SHARED_PROPOSE_TTL_MS = 60 * 60_000;
const SLACK_MS = 2 * 60_000;
export const MAX_APPROVERS = 12;

export const keyHashOf = (address: string): string => {
  try {
    return deserializeAddress(address).pubKeyHash;
  } catch {
    return "";
  }
};

/** Problems with a proposed team, in plain words; empty when it is fine. */
export function teamProblems(t: Team): string[] {
  const out: string[] = [];
  if (t.members.length < 1) out.push("Keep at least one approver.");
  if (t.members.length > MAX_APPROVERS) out.push(`A desk takes at most ${MAX_APPROVERS} approvers.`);
  if (new Set(t.members).size !== t.members.length) out.push("Someone is listed twice.");
  if (!Number.isInteger(t.threshold) || t.threshold < 1) out.push("At least one approval must be needed.");
  else if (t.threshold > t.members.length) out.push("More approvals are needed than there are approvers, so nothing could be paid.");
  return out;
}

export const sameTeam = (a: Team, b: Team) => a.threshold === b.threshold && a.members.length === b.members.length && a.members.every((m, i) => m === b.members[i]);

/** The Settings output as it stands, and what it says. */
export async function readTeam(provider: Reader, record: DeploymentRecord): Promise<SettingsState & { utxo: UTxO }> {
  const utxo = await currentSettingsUtxo(provider, record);
  if (!utxo.output.plutusData) throw new Error("the Settings output carries no inline datum");
  return { ...decodeSettings(utxo.output.plutusData), utxo };
}

/** The record with the team the chain holds. `addresses` says who each key is; an unknown one is left blank. */
export function withTeam(record: DeploymentRecord, team: Team, addresses: string[]): DeploymentRecord {
  const known = [...addresses, ...record.roles.approvers.map((a) => a.address)];
  return {
    ...record,
    roles: { ...record.roles, approvers: team.members.map((keyHash) => ({ keyHash, address: known.find((a) => keyHashOf(a) === keyHash) ?? "" })) },
    settings: { ...record.settings, threshold: team.threshold },
  };
}

export type TeamTxInput = {
  record: DeploymentRecord;
  provider: Reader;
  build: BuildTx;
  /** Who authorises the change and pays for it. */
  admin: { address: string; utxos: UTxO[] };
  /** For a shared administrator: who will sign. */
  signing?: AdminSigning;
  now?: number;
  /** How far back the validity window starts, to allow for clocks that differ. */
  slackMs?: number;
  /** How long after `now` an announcement stays valid. */
  ttlMs?: number;
};

const datumOf = (s: SettingsState): SettingsDatum => ({
  current: walletConfigToData(s.current),
  next: s.next ? walletConfigToData(s.next) : null,
  nextApply: s.nextApply,
});

/** Each member's address must be that member's: it is where the desk lets them take change. */
export function addressProblems(team: Team, addresses: string[]): string[] {
  return addresses.length === team.members.length && addresses.every((a, i) => keyHashOf(a) === team.members[i]) ? [] : ["The addresses given are not the approvers' own."];
}

/** The rules change that goes with a team: the desk lets exactly these addresses take change. */
export function payerChange(record: DeploymentRecord, addresses: string[]) {
  const change = { payers: addresses };
  const preview = previewChange(record, change);
  return { change, ...preview };
}

/**
 * Announce a new team. It can be applied from `nextApply`. When the approvers'
 * addresses change, the same transaction updates the desk's recipient rule, so
 * a new approver can pay a network fee; `changed` lists the rule scripts that
 * then need publishing, as after any rules change.
 */
export async function buildTeamProposal(input: TeamTxInput & { team: Team; addresses: string[] }): Promise<{ tx: string; nextApply: number; changed: RuleKey[] }> {
  const { record } = input;
  const problems = [...teamProblems(input.team), ...addressProblems(input.team, input.addresses)];
  if (problems.length > 0) throw new Error(problems.join(" "));
  const state = await readTeam(input.provider, record);
  if (sameTeam(state.current, input.team)) throw new Error("That is already the team.");
  const slack = input.slackMs ?? SLACK_MS;
  const validFrom = (input.now ?? Date.now()) - slack;
  const ttlMs = slack + (input.ttlMs ?? (record.roles.admin.shared ? SHARED_PROPOSE_TTL_MS : PROPOSE_TTL_MS));
  const applyDelay = record.settings.applyDelayMs;
  const signing = input.signing ?? { signers: [] };
  const rules = payerChange(record, input.addresses);
  const loaded = loadDeployment(record);
  let swap: PartEntry[] | null = null;
  if (rules.changed.length > 0) {
    const walletUtxo = await currentWalletUtxo(input.provider, record);
    swap = rulesChangeParts({
      wallet: loaded.wallet,
      oldDesk: loaded.desk,
      newDesk: rules.newDesk,
      walletUtxo,
      currentState: readDeskState(loaded.desk, walletUtxo),
      admin: record.roles.admin,
      signing,
      networkId: record.networkId,
    });
  }
  const parts: PartEntry[] = [
    proposeParts({
      script: loaded.settings,
      settingsUtxo: state.utxo,
      datum: datumOf(state),
      newValue: walletConfigToData(input.team),
      validFrom,
      ttlMs,
      applyDelay,
      proposeAuth: adminCredential(record.roles.admin),
      authorizer: adminAuthorizer(record.roles.admin),
    }),
    // The rules change brings the administrator's authorisation with it.
    swap ?? adminParts(record.roles.admin, signing, record.networkId),
  ];
  return { tx: await input.build(parts, input.admin), nextApply: proposalTiming({ validFrom, applyDelay, ttlMs }).nextApply, changed: rules.changed };
}

/** Put the announced team into force, once its delay has passed. */
export async function buildTeamApply(input: TeamTxInput): Promise<{ tx: string; team: Team }> {
  const { record } = input;
  const state = await readTeam(input.provider, record);
  if (!state.next || state.nextApply === null) throw new Error("No change of team is waiting.");
  const slack = (input.slackMs ?? SLACK_MS) / 4;
  const validFrom = (input.now ?? Date.now()) - slack;
  if (validFrom < state.nextApply + 1000) throw new Error(`This change can be applied from ${new Date(state.nextApply + slack + 1000).toUTCString()}.`);
  const parts: PartEntry[] = [
    applyParts({
      script: loadDeployment(record).settings,
      settingsUtxo: state.utxo,
      datum: datumOf(state),
      validFrom,
      applyAuth: adminCredential(record.roles.admin),
      authorizer: adminAuthorizer(record.roles.admin),
    }),
    adminParts(record.roles.admin, input.signing ?? { signers: [] }, record.networkId),
  ];
  return { tx: await input.build(parts, input.admin), team: state.next };
}

/**
 * Problems with co-signing a team change, from the chain and the transaction's
 * own bytes. `announce` is what the screen describes when a change is being
 * announced; without it the transaction is checked as applying the waiting one.
 */
export async function checkTeamProposal(input: {
  record: DeploymentRecord;
  provider: Reader & { fetchUTxOs(txHash: string): Promise<UTxO[]> };
  tx: string;
  me: string;
  announce?: Team & { nextApply: number; addresses: string[] };
}): Promise<string[]> {
  const { record, announce } = input;
  const admin = record.roles.admin.shared;
  if (!admin) return ["This desk has a single administrator; there is nothing to co-sign."];
  const state = await readTeam(input.provider, record);
  let expected: SettingsDatum;
  let wallet: Parameters<typeof teamProblemsIn>[0]["wallet"];
  if (announce) {
    const team = { members: announce.members, threshold: announce.threshold };
    const problems = [...teamProblems(team), ...addressProblems(team, announce.addresses)];
    if (problems.length > 0) return problems;
    expected = { current: walletConfigToData(state.current), next: walletConfigToData(team), nextApply: announce.nextApply };
    const rules = payerChange(record, announce.addresses);
    if (rules.changed.length > 0) {
      const loaded = loadDeployment(record);
      const walletUtxo = await currentWalletUtxo(input.provider, record);
      const current = readDeskState(loaded.desk, walletUtxo);
      wallet = {
        walletUtxo,
        expectedDatum: walletDatumToData(deskDatum(rules.newDesk, stateAfterChange(loaded.desk, rules.newDesk, current))),
        removed: rules.changed.map((k) => loaded.desk.hashes[k]!),
        added: rules.changed.map((k) => rules.newDesk.hashes[k]!),
      };
    }
  } else {
    if (!state.next) return ["No change of team is waiting on the network."];
    expected = { current: walletConfigToData(state.next), next: null, nextApply: null };
  }
  return teamProblemsIn({
    tx: input.tx,
    admin,
    networkId: record.networkId,
    settingsUtxo: state.utxo,
    expectedDatum: settingsDatumToData(expected),
    wallet,
    me: input.me,
    resolveInput: async (ref) => (await input.provider.fetchUTxOs(ref.txHash)).find((u) => u.output && u.input.outputIndex === ref.outputIndex),
  });
}
