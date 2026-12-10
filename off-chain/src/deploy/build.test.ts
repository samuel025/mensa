import { describe, expect, it } from "vitest";

import { buildDesk } from "../desk.js";
import { readDeskState } from "./build.js";

// The datum is read back from the CBOR the chain stores. This one is the real
// wallet datum from the preprod deployment after one 100 USDCx payment.
const REAL_DATUM =
  "d8799fa6581cb23005a05d7d3ed4ad8152581bc139df11b67d5af84914dc54f2cc7b00581c4751ebad646389a55a18735ce013ada378a3916d95ab2d14b3f09ede00581c16aa8c59a07e4438bb3f7ea433f631d6b0b00fd4f105a796db63a6ddd8799f1b000001a2626648001a05fd8220ff581c6c1b15660a07cd3945ce881c7b47ed112e10fe477b2f1fe425860c6fd8799f1b000001a2626648001a003d0900ff581c022f8f321b8d3edd2774eba38a8a29530f7fd477d27ebd52a3ee9ec300581cf5276b6d055dcf542a03aba08496ed961a53908438a878c6026cdc9300a0ff";

describe("readDeskState", () => {
  it("reads both period states from the real preprod datum", async () => {
    const { readFileSync } = await import("node:fs");
    const record = JSON.parse(readFileSync(new URL("../../../deployments/preprod.json", import.meta.url), "utf8"));
    const desk = buildDesk(record.desk.config);
    const state = readDeskState(desk, { input: { txHash: "00", outputIndex: 0 }, output: { address: "", amount: [], plutusData: REAL_DATUM } });
    expect(state.token).toEqual({ period: 1796947200000, accSpend: 100_500_000 });
    expect(state.ada).toEqual({ period: 1796947200000, accSpend: 4_000_000 });
  });

  it("refuses a UTxO with no datum", async () => {
    const { readFileSync } = await import("node:fs");
    const record = JSON.parse(readFileSync(new URL("../../../deployments/preprod.json", import.meta.url), "utf8"));
    const desk = buildDesk(record.desk.config);
    expect(() => readDeskState(desk, { input: { txHash: "00", outputIndex: 0 }, output: { address: "", amount: [] } })).toThrow(/no inline datum/);
  });
});
