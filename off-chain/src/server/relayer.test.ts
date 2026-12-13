import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { Store } from "./db.js";
import { type RelayerDeps, relayOnce } from "./relayer.js";

const record = JSON.parse(readFileSync(new URL("../../../deployments/preprod.json", import.meta.url), "utf8"));
const wallet = record.wallet.address as string;

describe("the relayer", () => {
  it("collects one waiting order per pass, leaves dust, and does not repeat itself while the network catches up", async () => {
    const store = Store.memory();
    for (const [order, address] of [["PAID-1", "addr_a"], ["PAID-2", "addr_b"], ["DUST", "addr_c"], ["EMPTY", "addr_d"]]) {
      await store.insertAccount({ wallet, order, amount: "5000000", address, createdAt: new Date(1).toISOString() });
    }
    const amounts: Record<string, bigint> = { addr_a: 5_000_000n, addr_b: 2_000_000n, addr_c: 10n };
    const collected: string[] = [];
    let now = 1_000_000;
    const deps: RelayerDeps = {
      store,
      chain: { waiting: async (addresses) => addresses.filter((a) => amounts[a]).map((a) => ({ address: a, ref: `${a}#0`, amount: amounts[a], txHash: a, blockTime: 1 })) },
      relayer: { address: "relayer", collect: async (_, order) => (collected.push(order), `tx-${order}`) },
      recordOf: async () => record,
      quietUntil: new Map(),
      now: () => now,
      log: () => {},
    };
    await relayOnce(deps);
    await relayOnce(deps);
    expect(await relayOnce(deps)).toBeNull();
    expect([...collected].sort()).toEqual(["PAID-1", "PAID-2"]);
    now += 4 * 60_000; // still there: the earlier try did not land
    await relayOnce(deps);
    expect(collected).toHaveLength(3);
  });
});
