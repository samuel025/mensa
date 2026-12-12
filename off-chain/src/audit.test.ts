import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { describePayment, hashFile, KoiosSource, lookupReceipt, type ReceiptSource, type TxIo } from "./audit.js";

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

describe("KoiosSource", () => {
  // The real Koios answer for the accepted preprod payment (see README).
  const tx = JSON.parse(readFileSync(new URL("../test-fixtures/koios-tx-info.json", import.meta.url), "utf8"));
  const wallet = tx.inputs.find((i: { asset_list: unknown[] }) => i.asset_list.length > 0).payment_addr.bech32;
  const calls: { path: string; body: Record<string, unknown>; auth: string | null }[] = [];
  const fakeFetch = (async (url: string, init: { body: string; headers: Record<string, string> }) => {
    const path = new URL(url).pathname.replace("/api/chain", "");
    const body = JSON.parse(init.body);
    calls.push({ path, body, auth: init.headers.authorization ?? null });
    if (path === "/address_txs") return new Response(JSON.stringify([{ tx_hash: tx.tx_hash }]));
    if (path === "/tx_info") return new Response(JSON.stringify([{ ...tx, inputs: body._inputs ? tx.inputs : [] }]));
    return new Response("nope", { status: 404 });
  }) as unknown as typeof fetch;

  it("reads a real Koios transaction into the audit's shapes", async () => {
    const src = new KoiosSource("http://x/api/chain", { fetch: fakeFetch });
    const io = await src.txIo(tx.tx_hash);
    expect(io.inputs.some((i) => i.address === wallet)).toBe(true);
    const token = io.outputs.flatMap((o) => o.amount).filter((a) => a.unit.endsWith("5553444378"));
    expect(token.map((a) => a.quantity).sort()).toContain("100000000");
    expect(await src.txMetadata(tx.tx_hash, 7770)).toMatchObject({ id: expect.stringMatching(/^INV-PREPROD/) });
    expect(await src.txMetadata(tx.tx_hash, 1)).toBeNull();
    const info = await src.txInfo(tx.tx_hash);
    expect(info.feeLovelace).toBe(String(tx.fee));
    expect(info.blockTime).toBe(1796937728); // a real preprod block time, not NaN or undefined
  });

  it("finds the receipt through lookupReceipt and sends a token only when given one", async () => {
    calls.length = 0;
    const meta = tx.metadata["7770"] as { hash: string };
    const found = await lookupReceipt({
      source: new KoiosSource("http://x/api/chain", { fetch: fakeFetch, token: "secret" }),
      fileHash: meta.hash,
      walletAddress: wallet,
    });
    expect(found.receipt?.txHash).toBe(tx.tx_hash);
    expect(calls.every((c) => c.auth === "Bearer secret")).toBe(true);
    const none = await lookupReceipt({ source: new KoiosSource("http://x/api/chain", { fetch: fakeFetch }), fileHash: "00".repeat(32), walletAddress: wallet });
    expect(none.receipt).toBeNull();
  });
});

describe("listDeposits", () => {
  const WALLET = "addr_test1wallet";
  const UNIT = "aa".repeat(28) + "55";
  const io = (address: string, q: string) => ({ address, amount: [{ unit: "lovelace", quantity: "2000000" }, { unit: UNIT, quantity: q }] });
  const source = (txs: Record<string, { meta: unknown; inputs: ReturnType<typeof io>[]; outputs: ReturnType<typeof io>[] }>) => ({
    addressTxPage: async (_a: string, page: number) => (page === 1 ? Object.keys(txs).map((txHash) => ({ txHash })) : []),
    txMetadata: async (h: string, label: number) => (label === 7771 ? txs[h].meta : null),
    txIo: async (h: string) => ({ inputs: txs[h].inputs, outputs: txs[h].outputs }),
    txInfo: async () => ({ blockTime: 1_800_000_000, feeLovelace: "200000" }),
  });

  it("reports what the wallet gained, not what the metadata claims, and skips payments out", async () => {
    const { listDeposits } = await import("./audit.js");
    const rows = await listDeposits({
      walletAddress: WALLET,
      assetUnit: UNIT,
      source: source({
        in1: { meta: { id: "req-1", ref: "INV-1" }, inputs: [io(WALLET, "100"), io("addr_test1cust", "50")], outputs: [io(WALLET, "130")] },
        out1: { meta: { id: "req-2", ref: "INV-2" }, inputs: [io(WALLET, "130")], outputs: [io(WALLET, "100"), io("addr_test1sup", "30")] },
        none: { meta: null, inputs: [io(WALLET, "1")], outputs: [io(WALLET, "1")] },
      }),
    });
    expect(rows).toEqual([{ txHash: "in1", requestId: "req-1", reference: "INV-1", amount: 30n, unit: UNIT, blockTime: 1_800_000_000 }]);
  });
});
