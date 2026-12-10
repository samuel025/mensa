import { addWitnesses, signedKeyHashes } from "@meshsdk/core";

/**
 * The only cryptography the backend does: merge witness sets into a
 * transaction and read back which keys signed it. Injectable so the rules in
 * `app.ts` can be unit-tested without real transactions.
 */
export interface Signatures {
  /**
   * Merge `witnesses` (as returned by a wallet's `signTx(tx, true)`) into
   * `unsignedTx`. Throws if a witness does not verify against the body.
   * Returns the merged transaction and the key hashes whose signature verifies.
   */
  merge(unsignedTx: string, witnesses: string[]): Promise<{ tx: string; signers: string[] }>;
}

export const meshSignatures: Signatures = {
  async merge(unsignedTx, witnesses) {
    const tx = witnesses.length === 0 ? unsignedTx : await addWitnesses(unsignedTx, ...witnesses);
    return { tx, signers: await signedKeyHashes(tx) };
  },
};
