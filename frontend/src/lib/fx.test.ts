import { describe, expect, it } from "vitest";

import { convert, formatLocal, readRates } from "./fx";

describe("amounts in a local currency", () => {
  it("converts token units at the rate", () => {
    expect(convert(1_724_137_931n, 1450)).toBeCloseTo(2_500_000, 0);
    expect(convert(5_000_000n, undefined)).toBeNull();
    expect(convert(5_000_000n, 0)).toBeNull();
  });
  it("writes it as money", () => {
    expect(formatLocal(2_500_000, "NGN")).toBe("₦2,500,000");
    expect(formatLocal(12.5, "GBP")).toBe("£12.50");
  });
  it("takes only a sound answer from the rate service", () => {
    expect(readRates({ result: "error" }, 0)).toBeNull();
    expect(readRates({ result: "success", rates: { NGN: 1400, BAD: "x", NEG: -1 }, time_last_update_unix: 10 }, 5)).toEqual({ rates: { NGN: 1400 }, updated: 10_000, fetched: 5 });
  });
});
