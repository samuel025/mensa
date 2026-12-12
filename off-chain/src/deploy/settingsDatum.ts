import { deserializeDatum } from "@meshsdk/core";

// Reads the Settings datum: the approvers and threshold in force, and a change
// still waiting out its delay.

export type Team = { members: string[]; threshold: number };
export type SettingsState = { current: Team; next: Team | null; nextApply: number | null };

type Plutus = { constructor?: number | bigint; fields?: Plutus[]; list?: Plutus[]; int?: number | bigint | string; bytes?: string };

const teamOf = (d: Plutus): Team => {
  const [members, threshold] = d.fields ?? [];
  if (!members?.list || threshold?.int === undefined) throw new Error("the Settings datum has an unexpected shape");
  return { members: members.list.map((m) => String(m.bytes)), threshold: Number(threshold.int) };
};

const some = (d: Plutus | undefined): Plutus | null => (d && Number(d.constructor) === 0 ? (d.fields?.[0] ?? null) : null);

export function decodeSettings(cbor: string): SettingsState {
  return settingsFromData(deserializeDatum(cbor));
}

/** The same from the datum already parsed into the ledger's JSON form, as chain indexers return it. */
export function settingsFromData(data: unknown): SettingsState {
  const [current, next, nextApply] = (data as Plutus).fields ?? [];
  if (!current || !next || !nextApply) throw new Error("the Settings datum has an unexpected shape");
  const pending = some(next);
  const at = some(nextApply);
  return { current: teamOf(current), next: pending ? teamOf(pending) : null, nextApply: at ? Number(at.int) : null };
}
