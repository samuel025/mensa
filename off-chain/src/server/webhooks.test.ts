import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Store } from "./db.js";
import { type ChainView, isPublicAddress, post, signatureOf, watchOnce, webhookUrlProblem } from "./webhooks.js";

const record = JSON.parse(readFileSync(new URL("../../../deployments/preprod.json", import.meta.url), "utf8"));
const wallet = record.wallet.address as string;

describe("where a webhook may point", () => {
  it("accepts a public https address and nothing on this machine or a private network", () => {
    expect(webhookUrlProblem("https://shop.example.com/hook")).toBeNull();
    for (const url of ["http://shop.example.com", "https://localhost/x", "https://127.0.0.1/x", "https://10.1.2.3/x", "https://192.168.0.5/x", "https://169.254.169.254/x", "https://[::1]/x", "https://[::ffff:127.0.0.1]/x", "https://2130706433/x", "https://a:b@shop.example.com", "nonsense"]) {
      expect(webhookUrlProblem(url), url).not.toBeNull();
    }
    expect(isPublicAddress("8.8.8.8")).toBe(true);
    for (const ip of ["0.0.0.0", "172.20.0.1", "100.64.0.1", "fd00::1", "fe80::1"]) expect(isPublicAddress(ip), ip).toBe(false);
  });

  it("refuses at send time too", async () => {
    await expect(post("https://127.0.0.1:1/x", "{}", {})).rejects.toThrow("public internet");
  });
});

describe("telling a shop", () => {
  let server: Server;
  let url: string;
  let answer = 200;
  const got: { body: string; signature: string }[] = [];
  beforeEach(async () => {
    answer = 200;
    got.length = 0;
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        got.push({ body, signature: String(req.headers["mensa-signature"]) });
        res.writeHead(answer).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
  });
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  const start = Date.parse("2026-12-13T12:00:00Z");
  const later = start / 1000 + 100;
  const chain: ChainView = {
    deposits: async () => [
      { txHash: "aa".repeat(32), requestId: "ORDER-1", amount: 6_000_000n, unit: record.asset.unit, blockTime: later },
      { txHash: "bb".repeat(32), requestId: "OLD", amount: 1n, unit: record.asset.unit, blockTime: start / 1000 - 3600 },
    ],
    waiting: async (addresses, unit) => (unit === record.asset.unit ? [{ address: addresses[0], ref: `${"cc".repeat(32)}#0`, amount: 5_000_000n, txHash: "cc".repeat(32), blockTime: later }] : []),
  };

  async function setup() {
    const store = Store.memory();
    await store.setWebhook({ wallet, url, secret: "s3cret", createdAt: new Date(start).toISOString() });
    await store.insertAccount({ wallet, order: "ORDER-2", amount: "5000000", address: "addr_test1account", createdAt: new Date(start).toISOString() });
    let now = start + 200_000;
    const deps = { store, chain, allowLocal: true, recordOf: async () => record, now: () => now };
    return { store, deps, pass: (ms: number) => (now += ms) };
  }

  it("sends each new event once, signed, and nothing from before the address was given", async () => {
    const { deps } = await setup();
    await watchOnce(deps);
    await watchOnce(deps);
    const events = got.map((g) => JSON.parse(g.body));
    expect(events.map((e) => [e.type, e.order, e.amount]).sort()).toEqual([["account.funded", "ORDER-2", "5000000"], ["payment.received", "ORDER-1", "6000000"]]);
    // Money arriving at an account is not the order settled.
    expect(events.find((e) => e.type === "account.funded")).toMatchObject({ expected: "5000000", settled: false });
    const [t, v1] = got[0].signature.split(",").map((p) => p.split("=")[1]);
    expect(v1).toBe(createHmac("sha256", "s3cret").update(`${t}.${got[0].body}`).digest("hex"));
    expect(got[0].signature).toBe(signatureOf("s3cret", Number(t), got[0].body));
  });

  it("calls an order settled only when what reached the desk covers its price", async () => {
    const { store, deps } = await setup();
    await store.insertAccount({ wallet, order: "ORDER-1", amount: "7000000", address: "addr_test1other", createdAt: new Date(start).toISOString() });
    await watchOnce(deps);
    expect(got.map((g) => JSON.parse(g.body)).find((e) => e.type === "payment.received")).toMatchObject({ order: "ORDER-1", amount: "6000000", expected: "7000000", settled: false });
  });

  it("tries again after a wait when the shop does not accept, then stops once it does", async () => {
    const { store, deps, pass } = await setup();
    answer = 500;
    await watchOnce(deps);
    expect(got).toHaveLength(2);
    await watchOnce(deps);
    expect(got).toHaveLength(2); // not yet due
    answer = 204;
    pass(61_000);
    await watchOnce(deps);
    await watchOnce(deps);
    expect(got).toHaveLength(4);
    expect((await store.listWebhookEvents(wallet)).every((e) => e.deliveredAt !== null && e.attempts === 2)).toBe(true);
  });
});
