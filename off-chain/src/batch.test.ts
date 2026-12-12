import { describe, expect, it } from "vitest";

import { amountUnits, csvRows, MAX_BATCH_LINES, parseBatch, totalOf } from "./batch.js";

const suppliers = [
  { address: "addr_test1acme", name: "Acme" },
  { address: "addr_test1bolt", name: "Bolt, Freight & Co" },
];

describe("a batch file", () => {
  it("reads names or addresses, quoted cells and a header", () => {
    const r = parseBatch('﻿supplier,amount,reference\r\nacme,"1,200.50",INV-1\r\n\r\n"Bolt, Freight & Co",3,"said ""go"""\r\naddr_test1acme,0.000001,\r\n', suppliers);
    expect(r.problems).toEqual([]);
    expect(r.lines).toEqual([
      { supplierAddress: "addr_test1acme", amount: "1200500000", reference: "INV-1" },
      { supplierAddress: "addr_test1bolt", amount: "3000000", reference: 'said "go"' },
      { supplierAddress: "addr_test1acme", amount: "1", reference: "" },
    ]);
    expect(totalOf(r.lines)).toBe(1_203_500_001n);
  });

  it("reads semicolons", () => {
    expect(csvRows("Acme;5;x")).toEqual([["Acme", "5", "x"]]);
  });

  it("refuses what it cannot be sure of", () => {
    for (const bad of ["12,50", "-3", "0", "1e3", "", "1.0000001"]) expect(amountUnits(bad)).toBeNull();
    const r = parseBatch("Acme,5\nStranger,5\nAcme,free", suppliers);
    expect(r.problems).toEqual(['Row 2: "Stranger" is not an approved supplier.', 'Row 3: "free" is not an amount such as 50 or 50.25.']);
    expect(parseBatch("Acme,1\n".repeat(MAX_BATCH_LINES + 1), suppliers).problems[0]).toMatch(/at most 20/);
    expect(parseBatch("supplier,amount", suppliers).problems).toEqual(["The file has no payments in it."]);
    expect(parseBatch("Acme,5", [...suppliers, { address: "addr_test1other", name: "ACME" }]).problems[0]).toMatch(/more than one/);
  });
});
