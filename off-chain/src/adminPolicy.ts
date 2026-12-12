import { type NativeScript, type PartEntry, guard, resolveNativeScriptHash, serializeNativeScript, serializeRewardAddress, validity, withdrawal } from "@meshsdk/core";
import type { Credential } from "@contracts-library/meshjs";

// Who may change a desk's rules or close it.
//
// A desk has either one administrator key, or a shared administrator: a native
// script that any `threshold` of the listed keys satisfy. The wallet and Settings
// contracts already accept a script as their authority (they look for a zero-ADA
// withdrawal from it), so a shared administrator needs no new contract code.
//
// Creating a desk also needs the administrator's authority, before the other
// people have signed anything. So the script has a second branch: the creator
// alone, only in transactions that expire before `setupEndsSlot`. After that slot
// the branch can never be used again.

export type SharedAdmin = {
  threshold: number;
  keyHashes: string[];
  /** The person who creates the desk; one of `keyHashes`. */
  creator: string;
  /** The creator may act alone until this slot, and never after it. */
  setupEndsSlot: string;
};

/** The administrator as a deployment record names it. `keyHash` is the person who created the desk. */
export type Admin = { keyHash: string; shared?: SharedAdmin };

export const MAX_ADMINS = 10;
/** How long the creator has to finish making the desk, in slots (one per second on the public networks). */
export const SETUP_SLOTS = 2 * 3600;

/** Problems with a shared administrator, in plain words; empty when it is fine. */
export function sharedAdminProblems(s: SharedAdmin): string[] {
  const out: string[] = [];
  if (s.keyHashes.length < 2 || s.keyHashes.length > MAX_ADMINS) out.push(`A shared administrator needs between 2 and ${MAX_ADMINS} people.`);
  if (new Set(s.keyHashes).size !== s.keyHashes.length) out.push("Each administrator must be a different person.");
  if (s.keyHashes.some((k) => !/^[0-9a-f]{56}$/.test(k))) out.push("An administrator's key is not valid.");
  if (!Number.isInteger(s.threshold) || s.threshold < 2 || s.threshold > s.keyHashes.length) {
    out.push("At least 2 people, and at most all of them, must agree on an administrator change.");
  }
  if (!s.keyHashes.includes(s.creator)) out.push("The person creating the desk must be one of the administrators.");
  if (!/^[0-9]+$/.test(s.setupEndsSlot)) out.push("The setup deadline is not a slot number.");
  return out;
}

export function sharedAdminScript(s: SharedAdmin): NativeScript {
  const problems = sharedAdminProblems(s);
  if (problems.length > 0) throw new Error(problems.join(" "));
  return {
    type: "any",
    scripts: [
      { type: "all", scripts: [{ type: "sig", keyHash: s.creator }, { type: "before", slot: s.setupEndsSlot }] },
      { type: "atLeast", required: s.threshold, scripts: s.keyHashes.map((keyHash) => ({ type: "sig" as const, keyHash })) },
    ],
  };
}

/** The native script that holds the desk's authority, and its stored outputs. */
export function adminScript(a: Admin): NativeScript {
  return a.shared ? sharedAdminScript(a.shared) : { type: "sig", keyHash: a.keyHash };
}

export function adminScriptCbor(a: Admin, networkId: 0 | 1): string {
  return serializeNativeScript(adminScript(a), undefined, networkId).scriptCbor as string;
}

/** The credential the contracts are parameterised by. */
export function adminCredential(a: Admin): Credential {
  return a.shared ? { kind: "script", hash: resolveNativeScriptHash(sharedAdminScript(a.shared)) } : { kind: "key", hash: a.keyHash };
}

export function adminRewardAddress(s: SharedAdmin, networkId: 0 | 1): string {
  return serializeRewardAddress(resolveNativeScriptHash(sharedAdminScript(s)), true, networkId);
}

/** Everyone who holds some of the desk's authority. */
export function adminKeyHashes(a: Admin): string[] {
  return a.shared ? a.shared.keyHashes : [a.keyHash];
}

/**
 * Who will sign an administrator transaction: the creator alone during setup, or
 * a chosen set of at least `threshold` administrators.
 */
export type AdminSigning = { setup: true } | { signers: string[] };

/**
 * The parts that authorise an administrator action beyond what the library adds.
 * For a single key the library adds the required signer itself, so this is empty.
 */
export function adminParts(a: Admin, signing: AdminSigning, networkId: 0 | 1): PartEntry[] {
  if (!a.shared) return [];
  const s = a.shared;
  const script = sharedAdminScript(s);
  const signers = "setup" in signing ? [s.creator] : [...new Set(signing.signers)];
  if (!("setup" in signing)) {
    const unknown = signers.filter((k) => !s.keyHashes.includes(k));
    if (unknown.length > 0) throw new Error("One of the chosen signers is not an administrator of this desk.");
    if (signers.length < s.threshold) throw new Error(`This change needs ${s.threshold} administrators to sign; ${signers.length} chosen.`);
  }
  return [
    withdrawal.native({ rewardAddress: adminRewardAddress(s, networkId), script, amount: 0n }),
    ...signers.map((keyHash) => guard.pubKey({ keyHash })),
    ...("setup" in signing ? [validity({ invalidHereafter: BigInt(s.setupEndsSlot) })] : []),
  ];
}

/** How the library's builders should treat the administrator: they add nothing for a script. */
export function adminAuthorizer(a: Admin): { manual: true } | undefined {
  return a.shared ? { manual: true } : undefined;
}
