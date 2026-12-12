import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { contextFromRecord, receiptFile, verifyPayment } from "./verify.js";

// Real responses captured from Koios for the 25 USDCx payment made through the
// app on preprod (first desk). The verifier is run against them offline.
const fx = (n: string) => JSON.parse(readFileSync(new URL(n.startsWith("deposit") ? `../test-fixtures/koios-${n}.json` : `../test-fixtures/koios-verify-${n}.json`, import.meta.url), "utf8")) as unknown;
const record = JSON.parse(readFileSync(new URL("../../deployments/archive/preprod-first-desk.json", import.meta.url), "utf8"));
const TX = "7cebc842eaa70d5e6a3f9437f152c891bc6243bcd74688af4453b2e68ae9e562";

function chain(overrides: Partial<Record<"tx_info" | "utxo_info" | "tx_cbor", unknown>> = {}) {
  const seen: string[] = [];
  const f = (async (url: string) => {
    const ep = String(url).split("/").pop() as "tx_info" | "utxo_info" | "tx_cbor";
    seen.push(ep);
    return new Response(JSON.stringify(overrides[ep] ?? fx(ep)), { status: 200 });
  }) as unknown as typeof fetch;
  return { f, seen };
}

describe("verifyPayment", () => {
  const ctx = contextFromRecord(record);

  it("verifies the real preprod payment from the chain alone", async () => {
    const { f } = chain();
    const r = await verifyPayment(TX, ctx, { baseUrl: "http://chain", fetch: f });
    expect(r.checks.filter((c) => c.state === "fail")).toEqual([]);
    expect(r.verdict).toBe("verified");
    expect(r.payment).toMatchObject({ amount: 25_000_000n, fee: 125_000n });
    expect(r.approvedBy.length).toBeGreaterThanOrEqual(2);
    expect(r.checks.find((c) => c.id === "rules")?.label).toMatch(/All 6 of the wallet's rules ran/);
    expect(r.invoice).toMatchObject({ id: "INV-001", hash: "f94e242653b5753dc39b70098b43a984c9ec78f89f54c453b5b0a5b0ed65a3af" });
  });

  it("matches or rejects an invoice file's fingerprint", async () => {
    const good = await verifyPayment(TX, ctx, { baseUrl: "http://chain", fetch: chain().f, expectInvoiceHash: "F94E242653B5753DC39B70098B43A984C9EC78F89F54C453B5B0A5B0ED65A3AF" });
    expect(good.checks.find((c) => c.id === "invoice")?.state).toBe("pass");
    const bad = await verifyPayment(TX, ctx, { baseUrl: "http://chain", fetch: chain().f, expectInvoiceHash: "00".repeat(32) });
    expect(bad.verdict).toBe("failed");
  });

  it("fails when a listed rule did not run", async () => {
    const tx = (fx("tx_info") as { withdrawals: unknown[] }[])[0];
    const stripped = [{ ...tx, withdrawals: tx.withdrawals.slice(1) }];
    const r = await verifyPayment(TX, ctx, { baseUrl: "http://chain", fetch: chain({ tx_info: stripped }).f });
    expect(r.verdict).toBe("failed");
    expect(r.checks.find((c) => c.id === "rules")?.state).toBe("fail");
  });

  it("fails when the treasury fee is wrong", async () => {
    const tx = (fx("tx_info") as { outputs: { payment_addr: { bech32: string }; asset_list?: { quantity: string }[] }[] }[])[0];
    const outputs = tx.outputs.map((o) =>
      o.payment_addr.bech32 === ctx.treasuryAddress ? { ...o, asset_list: o.asset_list?.map((a) => ({ ...a, quantity: "1" })) } : o,
    );
    const r = await verifyPayment(TX, ctx, { baseUrl: "http://chain", fetch: chain({ tx_info: [{ ...tx, outputs }] }).f });
    expect(r.checks.find((c) => c.id === "fee")?.state).toBe("fail");
    expect(r.verdict).toBe("failed");
  });

  it("fails when too few approvers signed", async () => {
    const r = await verifyPayment(TX, { ...ctx, approvers: ["aa".repeat(28), ...ctx.approvers.slice(0, 1)], threshold: 2 }, { baseUrl: "http://chain", fetch: chain().f });
    expect(r.checks.find((c) => c.id === "approvals")?.state).toBe("fail");
  });

  it("says so when the transaction does not exist, and when it is not from this desk", async () => {
    expect((await verifyPayment("00".repeat(32), ctx, { baseUrl: "http://chain", fetch: chain({ tx_info: [] }).f })).verdict).toBe("not_found");
    const other = await verifyPayment(TX, { ...ctx, walletAddress: ctx.treasuryAddress }, { baseUrl: "http://chain", fetch: chain().f });
    expect(other.checks.find((c) => c.id === "wallet")?.state).toBe("fail");
    expect(other.verdict).toBe("failed");
  });

  it("turns a verified payment into a receipt file an auditor can keep", async () => {
    const r = await verifyPayment(TX, ctx, { baseUrl: "http://chain", fetch: chain().f });
    const f = receiptFile(r, ctx);
    expect(JSON.parse(JSON.stringify(f))).toMatchObject({
      type: "mensa-payment-receipt",
      verdict: "verified",
      transaction: TX,
      amount: "25000000",
      mensaFee: "125000",
      invoice: { id: "INV-001", fingerprintSha256: "f94e242653b5753dc39b70098b43a984c9ec78f89f54c453b5b0a5b0ed65a3af" },
    });
    expect(f.checks.every((c) => c.result !== "fail")).toBe(true);
    expect(f.recheck).toContain(TX);
  });
});

describe("verifyPayment on a deposit", () => {
  // A real deposit into the mock-token preprod desk: a wallet with none of the desk's keys paid 40 USDCx
  // against a payment request.
  const current = JSON.parse(readFileSync(new URL("../../deployments/archive/preprod-mock-desk.json", import.meta.url), "utf8"));
  const ctx = contextFromRecord(current);
  const DEP = "6eaf272392b0aba59f64f0491719402aea53dd7eafce9cf8262957855849e93f";
  const fetchOf = (tx: unknown) => (async () => new Response(JSON.stringify(tx), { status: 200 })) as unknown as typeof fetch;
  const real = fx("deposit-tx_info") as unknown;

  it("recognises it as a deposit and checks the wallet gained, with its rules untouched", async () => {
    const r = await verifyPayment(DEP, ctx, { baseUrl: "http://chain", fetch: fetchOf(real) });
    expect(r.kind).toBe("deposit");
    expect(r.verdict).toBe("verified");
    expect(r.deposit).toMatchObject({ amount: 40_000_000n, reference: "INV-IN-001" });
  });

  it("fails if the wallet's datum changed in the deposit", async () => {
    const tx = (real as { outputs: { datum_hash?: string }[] }[])[0];
    const outputs = tx.outputs.map((o) => (o.datum_hash ? { ...o, datum_hash: "00".repeat(32) } : o));
    const r = await verifyPayment(DEP, ctx, { baseUrl: "http://chain", fetch: fetchOf([{ ...tx, outputs }]) });
    expect(r.verdict).toBe("failed");
    expect(r.checks.find((c) => c.id === "datum")?.state).toBe("fail");
  });
});

