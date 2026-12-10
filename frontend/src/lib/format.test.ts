import { describe, expect, it } from "vitest";

import { parseUnits, short, units } from "./format";

describe("units", () => {
  it("formats token units with two decimals at least", () => {
    expect(units(50_250_000n)).toBe("50.25");
    expect(units(50_000_000n)).toBe("50.00");
    expect(units(250_000n)).toBe("0.25");
    expect(units(1n)).toBe("0.000001");
    expect(units(0n)).toBe("0.00");
  });

  it("groups thousands", () => {
    expect(units(1_234_567_890_000n)).toBe("1,234,567.89");
  });
});

describe("parseUnits", () => {
  it("round-trips what units prints", () => {
    for (const v of [1n, 250_000n, 50_250_000n, 999_999_999_999n]) {
      expect(parseUnits(units(v).replace(/,/g, ""))).toBe(v);
    }
  });

  it("rejects zero, negatives, junk and too many decimals", () => {
    for (const bad of ["", "0", "0.0", "-5", "abc", "1.1234567", "1,5", "1e3"]) {
      expect(parseUnits(bad)).toBeNull();
    }
  });

  it("accepts whole numbers and trims spaces", () => {
    expect(parseUnits(" 12 ")).toBe(12_000_000n);
  });
});

describe("short", () => {
  it("keeps short text and elides long text", () => {
    expect(short("abc")).toBe("abc");
    expect(short("a".repeat(60), 4, 4)).toBe("aaaa…aaaa");
  });
});
