/** Read a Cardano address the way a person pastes it; returns it in standard form with its payment key hash. */
export async function parseAddress(text: string): Promise<{ address: string; keyHash: string }> {
  const { Address, resolvePaymentKeyHash } = await import("@meshsdk/core-cst");
  const parsed = Address.fromString(text.trim());
  if (!parsed) throw new Error("That does not look like a Cardano wallet address.");
  const address = parsed.toBech32();
  return { address, keyHash: resolvePaymentKeyHash(address) };
}
