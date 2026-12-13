import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { Store } from "./db.js";
import { adaOnly, FAUCET_UNITS, pickGiftSource, type RelayerDeps, relayOnce } from "./relayer.js";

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
      relayer: { address: "relayer", collect: async (_, order) => (collected.push(order), `tx-${order}`), give: async () => "gift" },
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

describe("test money", () => {
  const utxo = (txHash: string, ada: bigint, units?: bigint) => ({
    input: { txHash, outputIndex: 0 },
    output: { address: "relayer", amount: [{ unit: "lovelace", quantity: String(ada) }, ...(units === undefined ? [] : [{ unit: "usdcx", quantity: String(units) }])] },
  });
  const plain = utxo("plain", 40_000_000n);
  const first = utxo("first", 20_000_000n, FAUCET_UNITS * 5n);
  const second = utxo("second", 20_000_000n, FAUCET_UNITS);

  it("keeps collections on plain ADA and gifts on the token outputs", () => {
    expect(adaOnly([plain, first, second])).toEqual([plain]);
    expect(pickGiftSource([plain, first, second], "usdcx", new Map(), 0)).toBe(first);
  });

  it("skips an output just spent, and one too small to give from", () => {
    const spent = new Map([["first#0", 1000]]);
    expect(pickGiftSource([plain, first, second], "usdcx", spent, 0)).toBe(second);
    expect(pickGiftSource([plain, first, second], "usdcx", spent, 1000)).toBe(first);
    expect(pickGiftSource([utxo("a", 2_000_000n, FAUCET_UNITS), utxo("b", 20_000_000n, 1n)], "usdcx", new Map(), 0)).toBeUndefined();
  });
});
