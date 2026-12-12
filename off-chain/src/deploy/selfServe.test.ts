import { describe, expect, it } from "vitest";

import { formProblems, type NewDeskForm, storageAddress } from "./selfServe.js";

const addr = (n: number) => `addr_test1${"q".repeat(50)}${n.toString().padStart(4, "a")}`;
const good: NewDeskForm = {
  approvers: [
    { address: addr(1), keyHash: "11".repeat(28) },
    { address: addr(2), keyHash: "22".repeat(28) },
  ],
  threshold: 2,
  suppliers: [addr(3)],
  treasuryAddress: addr(4),
  asset: { policy: "ab".repeat(28), name: "5553444378" },
  tokenCapUnits: 500_000_000,
  adaCapLovelace: 50_000_000,
  maxFeeLovelace: 3_000_000,
  feeBps: 50,
  depositUnits: 0,
};

describe("formProblems", () => {
  it("accepts a sensible form", () => expect(formProblems(good)).toEqual([]));
  it("refuses a threshold above the number of approvers", () => {
    expect(formProblems({ ...good, threshold: 3 }).join(" ")).toMatch(/approvals needed/);
  });
  it("refuses the same approver twice", () => {
    expect(formProblems({ ...good, approvers: [good.approvers[0], good.approvers[0]] }).join(" ")).toMatch(/different person/);
  });
  it("refuses a mainnet address on the test network, and no suppliers", () => {
    expect(formProblems({ ...good, suppliers: [`addr1${"q".repeat(60)}`] }).join(" ")).toMatch(/supplier/);
    expect(formProblems({ ...good, suppliers: [] }).join(" ")).toMatch(/at least|between 1 and 50/);
  });
  it("refuses a fee ceiling or a fee outside sensible bounds", () => {
    expect(formProblems({ ...good, maxFeeLovelace: 100 }).join(" ")).toMatch(/ceiling/);
    expect(formProblems({ ...good, feeBps: 0 }).join(" ")).toMatch(/fee must be/);
  });
});

describe("storageAddress", () => {
  it("is a script address on each network, differs between them, and depends on the administrator", () => {
    const k = "11".repeat(28);
    expect(storageAddress(0, { keyHash: k })).toMatch(/^addr_test1w/);
    expect(storageAddress(1, { keyHash: k })).toMatch(/^addr1w/);
    expect(storageAddress(0, { keyHash: k })).not.toBe(storageAddress(0, { keyHash: "22".repeat(28) }));
  });
});
