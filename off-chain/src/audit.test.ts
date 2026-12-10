import { describe, expect, it } from "vitest";

import { describePayment, hashFile, lookupReceipt, type ReceiptSource, type TxIo } from "./audit.js";

const WALLET = "addr_test1wallet";
const TREASURY = "addr_test1treasury";
const SUPPLIER = "addr_test1supplier";
const UNIT = "cc".repeat(28) + "5553444378";
const HASH = "ab".repeat(32);

const io = (address: string, usdc?: string): TxIo => ({
  address,
  amount: [{ unit: "lovelace", quantity: "2000000" }, ...(usdc ? [{ unit: UNIT, quantity: usdc }] : [])],
});

/** A chain with two transactions carrying the same hash: a forgery and the real payment. */
function chain(): ReceiptSource {
  const txs: Record<string, { meta: unknown; inputs: TxIo[]; outputs: TxIo[] }> = {
    forged: { meta: { hash: HASH, id: "FAKE" }, inputs: [io("addr_test1attacker")], outputs: [io(SUPPLIER, "1")] },
    real: {
      meta: { hash: HASH, id: "INV-001" },
      inputs: [io(WALLET, "500000000")],
      outputs: [io(SUPPLIER, "50000000"), io(TREASURY, "250000"), io(WALLET, "449750000")],
    },
    other: { meta: { hash: "cd".repeat(32), id: "INV-9" }, inputs: [io(WALLET)], outputs: [io(WALLET)] },
  };
  const order = ["forged", "other", "real"]; // newest first
  return {
    async addressTxPage(_address, page) {
      return page === 1 ? order.map((txHash) => ({ txHash })) : [];
    },
    async txMetadata(h) {
      return txs[h].meta;
    },
    async txIo(h) {
      return { inputs: txs[h].inputs, outputs: txs[h].outputs };
    },
    async txInfo() {
      return { blockTime: 1_700_000_000, feeLovelace: "400000" };
    },
  };
}

describe("audit", () => {
  it("hashes a file with SHA-256", async () => {
    expect(await hashFile(new TextEncoder().encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("finds the payment from the wallet and sets a forged receipt aside", async () => {
    const r = await lookupReceipt({ source: chain(), fileHash: HASH, walletAddress: WALLET });
    expect(r.receipt?.txHash).toBe("real");
    expect(r.receipt?.invoiceId).toBe("INV-001");
    expect(r.lookalikes).toEqual(["forged"]);
  });

  it("accepts an upper-case hash", async () => {
    const r = await lookupReceipt({ source: chain(), fileHash: HASH.toUpperCase(), walletAddress: WALLET });
    expect(r.receipt?.txHash).toBe("real");
  });

  it("reports no receipt for a file that was never paid", async () => {
    const r = await lookupReceipt({ source: chain(), fileHash: "ef".repeat(32), walletAddress: WALLET });
    expect(r.receipt).toBeNull();
    expect(r.lookalikes).toEqual([]);
    expect(r.truncated).toBe(false);
  });

  it("does not treat a forged receipt as a payment", async () => {
    const r = await lookupReceipt({ source: chain(), fileHash: HASH, walletAddress: "addr_test1otherdesk" });
    expect(r.receipt).toBeNull();
    expect(r.lookalikes).toEqual(["forged", "real"]);
  });

  it("flags a scan that stopped before the end", async () => {
    const endless: ReceiptSource = {
      ...chain(),
      async addressTxPage() {
        return [{ txHash: "other" }];
      },
    };
    const r = await lookupReceipt({ source: endless, fileHash: HASH, walletAddress: WALLET, maxPages: 3 });
    expect(r.truncated).toBe(true);
  });

  it("describes the payment: supplier, fee and total, ignoring the wallet's change", async () => {
    const r = await lookupReceipt({ source: chain(), fileHash: HASH, walletAddress: WALLET });
    const p = describePayment(r.receipt!, { walletAddress: WALLET, treasuryAddress: TREASURY, assetUnit: UNIT });
    expect(p.suppliers).toEqual([{ address: SUPPLIER, amount: 50_000_000n }]);
    expect(p.fee).toBe(250_000n);
    expect(p.total).toBe(50_250_000n);
  });
});
