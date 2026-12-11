import { describe, expect, it } from "vitest";

import { buildDesk } from "../desk.js";
import { MIN_WINDOW_MS, readDeskState, refusingRule, windowWithinPeriods } from "./build.js";

// The datum is read back from the CBOR the chain stores. This one is the real
// wallet datum from the first preprod desk after one 100 USDCx payment (archived in deployments/archive).
const REAL_DATUM =
  "d8799fa6581cb23005a05d7d3ed4ad8152581bc139df11b67d5af84914dc54f2cc7b00581c4751ebad646389a55a18735ce013ada378a3916d95ab2d14b3f09ede00581c16aa8c59a07e4438bb3f7ea433f631d6b0b00fd4f105a796db63a6ddd8799f1b000001a2626648001a05fd8220ff581c6c1b15660a07cd3945ce881c7b47ed112e10fe477b2f1fe425860c6fd8799f1b000001a2626648001a003d0900ff581c022f8f321b8d3edd2774eba38a8a29530f7fd477d27ebd52a3ee9ec300581cf5276b6d055dcf542a03aba08496ed961a53908438a878c6026cdc9300a0ff";

describe("readDeskState", () => {
  it("reads both period states from the real preprod datum", async () => {
    const { readFileSync } = await import("node:fs");
    const record = JSON.parse(readFileSync(new URL("../../../deployments/archive/preprod-first-desk.json", import.meta.url), "utf8"));
    // The scripts are the ones deployed then, taken from the record: the validator has
    // changed since, so rebuilding them from the config would give different hashes.
    const desk = { hashes: record.desk.hashes } as ReturnType<typeof buildDesk>;
    const state = readDeskState(desk, { input: { txHash: "00", outputIndex: 0 }, output: { address: "", amount: [], plutusData: REAL_DATUM } });
    expect(state.token).toEqual({ period: 1796947200000, accSpend: 100_500_000 });
    expect(state.ada).toEqual({ period: 1796947200000, accSpend: 4_000_000 });
  });

  it("refuses a UTxO with no datum", async () => {
    const { readFileSync } = await import("node:fs");
    const record = JSON.parse(readFileSync(new URL("../../../deployments/archive/preprod-first-desk.json", import.meta.url), "utf8"));
    const desk = buildDesk(record.desk.config);
    expect(() => readDeskState(desk, { input: { txHash: "00", outputIndex: 0 }, output: { address: "", amount: [] } })).toThrow(/no inline datum/);
  });
});

describe("windowWithinPeriods", () => {
  const DAY = 86_400_000;
  const at = (h: number, m = 0) => 1_796_900_000_000 - (1_796_900_000_000 % DAY) + (h * 60 + m) * 60_000; // a UTC day, h:m

  it("keeps a window that fits inside the period", () => {
    expect(windowWithinPeriods(at(10), 2 * 3_600_000, [DAY])).toEqual({ windowMs: 2 * 3_600_000, shortened: false });
  });

  it("cuts a window that would cross midnight UTC, and ends it before the reset", () => {
    const from = at(22, 3);
    const r = windowWithinPeriods(from, 2 * 3_600_000 + 5 * 60_000, [DAY]);
    expect(r?.shortened).toBe(true);
    expect(from + (r?.windowMs ?? 0)).toBeLessThan(at(24)); // strictly inside the period
  });

  it("asks to wait when too little of the period is left", () => {
    expect(windowWithinPeriods(at(23, 50), 3_600_000, [DAY])).toBeNull();
    expect(windowWithinPeriods(at(23, 44), 3_600_000, [DAY])?.windowMs).toBeGreaterThanOrEqual(MIN_WINDOW_MS);
  });

  it("uses the earliest reset when the caps have different intervals", () => {
    const r = windowWithinPeriods(at(10, 0), 5 * 3_600_000, [DAY, 3_600_000 * 12]);
    expect(at(10) + (r?.windowMs ?? 0)).toBeLessThanOrEqual(at(12));
  });
});

describe("refusingRule", () => {
  it("names the rule from the Reward index, which follows ascending script-hash order", async () => {
    const { readFileSync } = await import("node:fs");
    const record = JSON.parse(readFileSync(new URL("../../../deployments/archive/preprod-first-desk.json", import.meta.url), "utf8"));
    // Observed on preprod: an unlisted supplier failed Reward[4], a missing fee Reward[5], an over-long window Reward[1].
    expect(refusingRule("withdrawal: script evaluation failed: Reward[4] failed", record)).toBe("supplier allow-list");
    expect(refusingRule("withdrawal: script evaluation failed: Reward[5] failed", record)).toBe("treasury fee");
    expect(refusingRule("withdrawal: script evaluation failed: Reward[1] failed", record)).toBe("spending cap for the payment token");
    expect(refusingRule("the network is down", record)).toBeNull();
  });
});
