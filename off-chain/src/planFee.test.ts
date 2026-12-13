import { describe, expect, it } from "vitest";

import { BUSINESS_PLAN, chargeFor } from "./planFee.js";

const { monthly } = BUSINESS_PLAN;
const now = 1_800_000_000_000;
const hour = 3_600_000;

describe("the monthly charge", () => {
  it("is owed by a desk that has never paid it, and records a period", () => {
    const due = chargeFor(monthly, { paidUntil: 0 }, now, now + hour);
    expect(due.charge).toBe(monthly.fee);
    expect(due.next.paidUntil).toBeGreaterThan(now + monthly.periodMs - 120_000);
    expect(due.next.paidUntil).toBeLessThanOrEqual(now + monthly.periodMs - 1_000);
  });

  it("is not owed while the whole payment window is inside the paid period", () => {
    const state = { paidUntil: now + hour };
    expect(chargeFor(monthly, state, now, now + hour)).toEqual({ charge: 0, next: state });
  });

  it("is owed again once the window runs past the paid period", () => {
    expect(chargeFor(monthly, { paidUntil: now + hour - 1_000 }, now, now + hour).charge).toBe(monthly.fee);
  });
});
