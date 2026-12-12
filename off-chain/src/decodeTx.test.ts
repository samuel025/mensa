import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { checkAgainstInvoice, decodeTx, readPayment } from "./decodeTx.js";

// A real payment built by the devnet test (MENSA_WRITE_FIXTURES=1 regenerates it).
const f = JSON.parse(readFileSync(new URL("../test-fixtures/payment-tx.json", import.meta.url), "utf8"));
const ctx = {
  walletAddress: f.walletAddress,
  treasuryAddress: f.treasuryAddress,
  payerAddresses: f.payerAddresses,
  assetUnit: f.assetUnit,
};
const facts = {
  supplierAddress: f.supplierAddress,
  amount: BigInt(f.amount),
  fileHash: f.fileHash,
  invoiceNumber: f.invoiceNumber,
  feeBps: f.feeBps,
};

describe("decodeTx", () => {
  const d = decodeTx(f.tx);

  it("reads the receipt, signers and fee from the transaction itself", () => {
    expect(d.receipt).toEqual({ hash: f.fileHash, id: f.invoiceNumber });
    expect([...d.requiredSigners].sort()).toEqual([...f.requiredSigners].sort());
    expect(d.feeLovelace).toBeGreaterThan(0n);
  });

  it("sorts outputs into supplier, fee, wallet change and payer change", () => {
    const r = readPayment(d, ctx);
    expect(r.supplierPaid).toEqual([{ address: f.supplierAddress, amount: 50_000_000n }]);
    expect(r.feePaid).toBe(250_000n);
    expect(r.walletKeeps).toBe(449_750_000n); // 500 - 50 - 0.25
    expect(r.strangers).toEqual([]);
  });

  it("passes an honest transaction", () => {
    expect(checkAgainstInvoice(d, ctx, facts)).toMatchObject({ ok: true, problems: [] });
  });

  it("flags a different supplier, amount, fee rate, file or invoice number", () => {
    const bad = (over: object) => checkAgainstInvoice(d, ctx, { ...facts, ...over });
    expect(bad({ supplierAddress: f.treasuryAddress }).ok).toBe(false);
    expect(bad({ amount: 51_000_000n }).ok).toBe(false);
    expect(bad({ feeBps: 100 }).ok).toBe(false);
    expect(bad({ fileHash: "00".repeat(32) }).problems.join(" ")).toMatch(/hash/);
    expect(bad({ invoiceNumber: "INV-999" }).problems.join(" ")).toMatch(/invoice number/);
  });

  it("flags an output to an address nobody expects", () => {
    // Without the payer addresses, the payer's change looks like a stranger.
    const r = checkAgainstInvoice(d, { ...ctx, payerAddresses: [] }, facts);
    expect(r.ok).toBe(false);
    expect(r.reading.strangers).toHaveLength(1);
  });

  it("on a two-currency desk, flags the other currency going to the supplier or treasury", () => {
    const other = "ee".repeat(28) + "74455552";
    const two = { ...ctx, otherUnits: [other] };
    expect(checkAgainstInvoice(d, two, facts).ok).toBe(true);
    for (const to of [f.supplierAddress, f.treasuryAddress]) {
      const outputs = d.outputs.map((o) => (o.address === to ? { ...o, assets: [...o.assets, { unit: other, quantity: 1n }] } : o));
      expect(checkAgainstInvoice({ ...d, outputs }, two, facts).problems.join(" ")).toMatch(/another of the desk's currencies/);
    }
  });
});
