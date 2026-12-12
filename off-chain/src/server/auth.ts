import { createHash, randomBytes } from "node:crypto";

import { checkSignature, Ed25519PublicKey, getPublicKeyFromCoseKey } from "@meshsdk/core-cst";

// Sign-in with a wallet (CIP-30 signData). The server gives out a one-time
// message, the wallet signs it, and whoever holds that payment key gets a
// session. No password, no account, and nothing that can move money.

/** How long a person has to sign the message. */
export const CHALLENGE_MS = 5 * 60_000;
/** How long a sign-in lasts. */
export const SESSION_MS = 7 * 24 * 3_600_000;
/** Messages waiting to be signed; the oldest is dropped beyond this. */
const MAX_CHALLENGES = 5_000;

export type DataSignature = { signature: string; key: string };

/** The key hash that signed `message`, or null if the signature does not stand. */
export type MessageVerifier = (message: string, signed: DataSignature) => Promise<string | null>;

export const verifyMessage: MessageVerifier = async (message, signed) => {
  try {
    // The identity is the key that signed, never an address the caller names.
    if (!(await checkSignature(message, signed))) return null;
    return Ed25519PublicKey.fromBytes(getPublicKeyFromCoseKey(signed.key)).hash().hex();
  } catch {
    return null;
  }
};

export const tokenHash = (token: string): string => createHash("sha256").update(token).digest("hex");
export const newToken = (): string => randomBytes(32).toString("hex");

/** One-time messages, kept in memory: losing them on a restart only means signing again. */
export function challenges(now: () => number) {
  const open = new Map<string, number>();
  return {
    issue(): { message: string; expiresAt: number } {
      for (const [m, until] of open) if (until < now() || open.size >= MAX_CHALLENGES) open.delete(m);
      const message = `Sign in to Mensa. This proves who you are and moves no money. Code: ${randomBytes(16).toString("hex")}`;
      const expiresAt = now() + CHALLENGE_MS;
      open.set(message, expiresAt);
      return { message, expiresAt };
    },
    /** True once for a message this server gave out and that is still in time. */
    take(message: string): boolean {
      const until = open.get(message);
      open.delete(message);
      return until !== undefined && until >= now();
    },
  };
}
