import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { buildDesk, deskDatum, INITIAL_DESK_STATE } from "./desk.js";
import { supplierChangeParts, supplierDiff, withSuppliers } from "./supplierChange.js";

const A = "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp";
const B = "addr_test1qpcgn6x9aywhnllh8dauadjnut3amd2lh6tj0cl4xgvh002rlh6pm8qh3kywugsmphcdft9ucqspnd20au48jlg5tlzqp4u7f0"; // the treasury
// A third, real address, taken from the recorded devnet payment.
const C = JSON.parse(readFileSync(new URL("../test-fixtures/payment-tx.json", import.meta.url), "utf8")).supplierAddress as string;

const desk = buildDesk({
  walletHash: "aa".repeat(28),
  walletTokenName: "77616c6c6574",
  suppliers: [A],
  treasuryAddress: B,
  payerAddresses: [],
  asset: { policy: "bb".repeat(28), name: "55534443" },
  tokenCap: { interval: 86_400_000, maxSpend: 500_000_000 },
  adaCap: { interval: 86_400_000, maxSpend: 50_000_000 },
  maxFee: 3_000_000,
  feeBps: 50,
});

describe("supplierDiff", () => {
  it("lists what was added, removed and kept", () => {
    expect(supplierDiff(["a", "b"], ["b", "c"])).toEqual({ added: ["c"], removed: ["a"], kept: ["b"] });
  });
  it("is empty for an identical list", () => {
    expect(supplierDiff(["a"], ["a"])).toEqual({ added: [], removed: [], kept: ["a"] });
  });
});

describe("withSuppliers", () => {
  it("changes only the recipient script's hash", () => {
    const next = withSuppliers(desk, [A, C]);
    expect(next.hashes.recipients).not.toBe(desk.hashes.recipients);
    for (const k of ["assets", "tokenCap", "adaCap", "feeCap", "treasuryFee"] as const) {
      expect(next.hashes[k]).toBe(desk.hashes[k]);
    }
  });
  it("does not depend on the order or duplicates of the list", () => {
    expect(withSuppliers(desk, [C, A, A]).hashes.recipients).toBe(withSuppliers(desk, [A, C]).hashes.recipients);
  });
  it("treats a list that only adds the treasury as no change, since it is always allowed", () => {
    expect(withSuppliers(desk, [A, B]).hashes.recipients).toBe(desk.hashes.recipients);
  });
  it("refuses non-addresses, and allows an empty list, which pauses the desk", () => {
    expect(() => withSuppliers(desk, ["nonsense"])).toThrow();
    const paused = withSuppliers(desk, []);
    expect(paused.config.suppliers).toEqual([]);
    expect(paused.hashes.recipients).not.toBe(desk.hashes.recipients);
    expect(paused.hashes.tokenCap).toBe(desk.hashes.tokenCap); // only the allow-list changes
  });
  it("keeps the datum identical apart from the swapped hash", () => {
    const next = withSuppliers(desk, [A, C]);
    const before = deskDatum(desk, INITIAL_DESK_STATE).spenders;
    const after = deskDatum(next, INITIAL_DESK_STATE).spenders;
    expect(after.map((s) => s.scriptHash)).toEqual([next.hashes.recipients, ...before.slice(1).map((s) => s.scriptHash)]);
  });
});

describe("supplierChangeParts", () => {
  it("refuses a no-op change", () => {
    expect(() =>
      supplierChangeParts({
        wallet: desk.scripts.recipients,
        oldDesk: desk,
        newDesk: withSuppliers(desk, [A]),
        walletUtxo: { input: { txHash: "00".repeat(32), outputIndex: 0 }, output: { address: A, amount: [] } },
        currentState: INITIAL_DESK_STATE,
        admin: { kind: "key", hash: "22".repeat(28) },
      }),
    ).toThrow(/unchanged/);
  });
});
