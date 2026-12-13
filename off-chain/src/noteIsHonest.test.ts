import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { listDeposits, noteIsHonest, type ReceiptSource } from "./audit.js";
import { virtualAccountAddress } from "./virtualAccount.js";

// A collection names its order in a note that whoever collects writes. Only the
// address the money left may decide which order it pays.

const record = JSON.parse(readFileSync(new URL("../../deployments/preprod.json", import.meta.url), "utf8"));
const wallet = record.wallet.address as string;
const unit = record.asset.unit as string;
const accountOf = (order: string) => virtualAccountAddress(record.desk.config, order);
const paidFor = accountOf("ORDER-A");
const payer = "addr_test1qpvrzna0zj44c6qh9fn4aehejkuqlz0jn7pl3kvutlqr88v4zpx0u79yuksm7e64g8jqp3zuf6rd72znvzgh0p3zlt6qn7eadf";

describe("which order a deposit counts for", () => {
  const from = (...addresses: string[]) => addresses.map((address) => ({ address }));

  it("believes the note only when the money left that order's own account", async () => {
    expect(await noteIsHonest(from(wallet, paidFor, payer), wallet, "ORDER-A", accountOf)).toBe(true);
    expect(await noteIsHonest(from(wallet, paidFor, payer), wallet, "ORDER-B", accountOf)).toBe(false);
    expect(await noteIsHonest(from(wallet, paidFor, accountOf("ORDER-B")), wallet, "ORDER-B", accountOf)).toBe(false);
    expect(await noteIsHonest(from(wallet, paidFor), wallet, "ORDER-A")).toBe(false);
    // Money from ordinary wallets is the sender's own, whatever they call it.
    expect(await noteIsHonest(from(wallet, payer), wallet, "ORDER-B", accountOf)).toBe(true);
  });

  it("gives a relabelled collection to no order at all", async () => {
    const money = (n: number) => [{ unit, quantity: String(n) }];
    const source = {
      addressTxPage: async (_: string, page: number) => (page === 1 ? [{ txHash: "t1" }] : []),
      txMetadata: async () => ({ id: "ORDER-B", ref: "ORDER-B" }),
      txIo: async () => ({ inputs: [{ address: wallet, amount: money(10) }, { address: paidFor, amount: money(100) }], outputs: [{ address: wallet, amount: money(110) }] }),
      txInfo: async () => ({ blockTime: 1, feeLovelace: "0" }),
    } as unknown as ReceiptSource;
    const [row] = await listDeposits({ source, walletAddress: wallet, assetUnit: unit, accountOf });
    expect(row).toMatchObject({ requestId: "", reference: null, amount: 100n });
  });
});
