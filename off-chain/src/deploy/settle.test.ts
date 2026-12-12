import { describe, expect, it } from "vitest";

import { waitUntilSpendable } from "./deploy.js";

const utxo = (txHash: string) => ({ input: { txHash, outputIndex: 0 }, output: { address: "a", amount: [] } });

describe("waitUntilSpendable", () => {
  it("returns once the change is visible, well before the limit", async () => {
    let reads = 0;
    const started = Date.now();
    await waitUntilSpendable({ fetchAddressUTxOs: async () => (++reads < 3 ? [utxo("old")] : [utxo("new")]) }, "a", "new", 20_000, 10);
    expect(reads).toBe(3);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
  it("gives up at the limit when the change never appears, and tolerates failing reads", async () => {
    await expect(waitUntilSpendable({ fetchAddressUTxOs: async () => Promise.reject(new Error("busy")) }, "a", "new", 100, 10)).resolves.toBeUndefined();
  });
});
