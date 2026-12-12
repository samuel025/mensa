import { describe, expect, it } from "vitest";

import { assertDeskEmpty } from "./recover.js";

const record = { wallet: { address: "w", hash: "ab", tokenName: "cd" }, asset: { unit: "usd", name: "5553444378", decimals: 6 } } as never;
const provider = (amount: { unit: string; quantity: string }[] | null) => ({
  fetchAddressUTxOs: async () => (amount ? [{ input: { txHash: "t", outputIndex: 0 }, output: { address: "w", amount } }] : []),
});

describe("assertDeskEmpty", () => {
  const nft = { unit: "abcd", quantity: "1" };
  it("lets an empty desk close", async () => {
    await expect(assertDeskEmpty(record, provider([nft, { unit: "lovelace", quantity: "18000000" }]))).resolves.toBeUndefined();
  });
  it("refuses while the desk holds USDCx", async () => {
    await expect(assertDeskEmpty(record, provider([nft, { unit: "usd", quantity: "510000000" }]))).rejects.toThrow("still holds 510 USDCx");
  });
  it("refuses while the desk holds only its second currency", async () => {
    const two = { ...(record as object), moreAssets: [{ unit: "eur", name: "74455552", decimals: 6 }] } as never;
    await expect(assertDeskEmpty(two, provider([nft, { unit: "eur", quantity: "3000000" }]))).rejects.toThrow("still holds 3 tEUR");
  });
  it("refuses when the wallet cannot be read", async () => {
    await expect(assertDeskEmpty(record, provider(null))).rejects.toThrow("could not be read");
  });
  it("ignores tokens sent to the address outside the wallet output", async () => {
    const at = (txHash: string, amount: { unit: string; quantity: string }[]) => ({ input: { txHash, outputIndex: 0 }, output: { address: "w", amount } });
    await expect(assertDeskEmpty(record, { fetchAddressUTxOs: async () => [at("stray", [{ unit: "usd", quantity: "1" }]), at("t", [nft])] })).resolves.toBeUndefined();
  });
});
