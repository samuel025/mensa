import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "./app.js";
import { Store } from "./db.js";
import type { Signatures } from "./signatures.js";

// A stand-in for the Mesh signature layer: a "witness" is the first 8 hex
// characters of the transaction followed by the signer's key hash, so the
// rules in app.ts can be tested without building real transactions. The real
// layer is exercised against a devnet in desk.integration.test.ts.
const fake: Signatures = {
  async merge(tx, witnesses) {
    const signers: string[] = [];
    for (const w of witnesses) {
      if (!w.startsWith(tx.slice(0, 8))) throw new Error("does not verify");
      signers.push(w.slice(8));
    }
    return { tx: tx + signers.map((s) => s.slice(0, 2)).join(""), signers: [...new Set(signers)] };
  },
};

const K1 = "a1".repeat(28);
const K2 = "b2".repeat(28);
const K3 = "c3".repeat(28);
const OUTSIDER = "d4".repeat(28);
const TX = "84a40081825820" + "ab".repeat(20);
const witnessOf = (tx: string, key: string) => tx.slice(0, 8) + key;

describe("signature backend", () => {
  let server: Server;
  let base: string;
  let clock = 1_000_000;

  beforeEach(async () => {
    clock = 1_000_000;
    const app = createApp({ store: new Store(), signatures: fake, now: () => clock });
    server = createServer((req, res) => void app(req, res));
    await new Promise<void>((r) => server.listen(0, r));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  async function call(method: string, path: string, body?: unknown) {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  }

  async function newDesk() {
    return (await call("POST", "/api/desks", { name: "Treasury", approvers: [K1, K2, K3], threshold: 2 })).body;
  }
  const invoiceBody = (deskId: string, over: object = {}) => ({
    deskId,
    invoiceNumber: "INV-1",
    fileHash: "ab".repeat(32),
    supplierAddress: "addr_test1qsupplier",
    amount: "50000000",
    dueDate: "2026-12-31",
    ...over,
  });
  async function awaitingInvoice() {
    const desk = await newDesk();
    const inv = (await call("POST", "/api/invoices", invoiceBody(desk.id))).body;
    await call("PUT", `/api/invoices/${inv.id}/tx`, { unsignedTx: TX, requiredSigners: [K1, K2], validUntil: clock + 60_000 });
    return { desk, id: inv.id as string };
  }

  it("rejects a desk whose threshold exceeds its approvers", async () => {
    const r = await call("POST", "/api/desks", { name: "x", approvers: [K1, K2], threshold: 3 });
    expect(r.status).toBe(400);
  });

  it("registers an invoice and refuses duplicates of its number or file", async () => {
    const desk = await newDesk();
    expect((await call("POST", "/api/invoices", invoiceBody(desk.id))).status).toBe(201);
    const sameNumber = await call("POST", "/api/invoices", invoiceBody(desk.id, { fileHash: "cd".repeat(32) }));
    expect(sameNumber.status).toBe(409);
    const sameFile = await call("POST", "/api/invoices", invoiceBody(desk.id, { invoiceNumber: "INV-2" }));
    expect(sameFile.status).toBe(409);
  });

  it("validates invoice fields", async () => {
    const desk = await newDesk();
    const bad = async (over: object) => (await call("POST", "/api/invoices", invoiceBody(desk.id, over))).status;
    expect(await bad({ amount: "0" })).toBe(400);
    expect(await bad({ amount: "1.5" })).toBe(400);
    expect(await bad({ fileHash: "xyz" })).toBe(400);
    expect(await bad({ dueDate: "tomorrow" })).toBe(400);
    expect(await bad({ supplierAddress: "supplier" })).toBe(400);
  });

  it("refuses a transaction whose required signers are not approvers or too few", async () => {
    const desk = await newDesk();
    const inv = (await call("POST", "/api/invoices", invoiceBody(desk.id))).body;
    const put = (b: object) => call("PUT", `/api/invoices/${inv.id}/tx`, { unsignedTx: TX, validUntil: clock + 60_000, ...b });
    expect((await put({ requiredSigners: [K1, OUTSIDER] })).status).toBe(400);
    expect((await put({ requiredSigners: [K1] })).status).toBe(400); // below threshold 2
    expect((await put({ requiredSigners: [K1, K2], validUntil: clock - 1 })).status).toBe(400);
    expect((await put({ requiredSigners: [K1, K2], unsignedTx: "not-hex" })).status).toBe(400);
    expect((await put({ requiredSigners: [K1, K2] })).status).toBe(200);
  });

  it("collects approvals, rejects bad ones, and becomes ready when all required signed", async () => {
    const { id } = await awaitingInvoice();
    const approve = (w: string) => call("POST", `/api/invoices/${id}/approvals`, { witness: w });

    expect((await approve(witnessOf("00000000", K1))).status).toBe(400); // another transaction
    expect((await approve(witnessOf(TX, OUTSIDER))).status).toBe(403); // not an approver

    const first = await approve(witnessOf(TX, K1));
    expect(first.status).toBe(201);
    expect(first.body.status).toBe("awaiting_approval");
    expect(first.body.progress.missing).toEqual([K2]);

    expect((await approve(witnessOf(TX, K1))).status).toBe(409); // duplicate

    const second = await approve(witnessOf(TX, K2));
    expect(second.body.status).toBe("ready");

    const signed = await call("GET", `/api/invoices/${id}/signed`);
    expect(signed.body.complete).toBe(true);
    expect(signed.body.signers.sort()).toEqual([K1, K2].sort());
  });

  it("refuses late approvals, then lets the invoice be reset and rebuilt", async () => {
    const { id } = await awaitingInvoice();
    clock += 120_000; // past validUntil
    const late = await call("POST", `/api/invoices/${id}/approvals`, { witness: witnessOf(TX, K1) });
    expect(late.status).toBe(410);
    const reset = await call("POST", `/api/invoices/${id}/reset`);
    expect(reset.body.status).toBe("registered");
    expect(reset.body.unsignedTx).toBeNull();
    const again = await call("PUT", `/api/invoices/${id}/tx`, { unsignedTx: TX, requiredSigners: [K1, K2], validUntil: clock + 60_000 });
    expect(again.status).toBe(200);
  });

  it("marks an invoice paid only once it is ready", async () => {
    const { id } = await awaitingInvoice();
    const hash = "ef".repeat(32);
    expect((await call("POST", `/api/invoices/${id}/paid`, { txHash: hash })).status).toBe(409);
    await call("POST", `/api/invoices/${id}/approvals`, { witness: witnessOf(TX, K1) });
    await call("POST", `/api/invoices/${id}/approvals`, { witness: witnessOf(TX, K2) });
    expect((await call("POST", `/api/invoices/${id}/paid`, { txHash: "short" })).status).toBe(400);
    const paid = await call("POST", `/api/invoices/${id}/paid`, { txHash: hash });
    expect(paid.body.status).toBe("paid");
    expect(paid.body.txHash).toBe(hash);
    expect((await call("POST", `/api/invoices/${id}/reset`)).status).toBe(409);
  });

  it("keeps an audit log of what happened", async () => {
    const { id } = await awaitingInvoice();
    await call("POST", `/api/invoices/${id}/approvals`, { witness: witnessOf(TX, K1) });
    const inv = (await call("GET", `/api/invoices/${id}`)).body;
    expect(inv.log.map((l: any) => l.event)).toEqual(["registered", "tx_attached", "approved"]);
  });

  it("answers unknown routes and bad bodies without leaking internals", async () => {
    expect((await call("GET", "/api/nothing")).status).toBe(404);
    const res = await fetch(base + "/api/desks", { method: "POST", body: "not json" });
    expect(res.status).toBe(400);
  });
});

describe("supplier versions", () => {
  it("stores a version, lists newest first, and rejects malformed input", async () => {
    const app = createApp({ store: new Store(), signatures: fake });
    const server = createServer((req, res) => void app(req, res));
    await new Promise<void>((r) => server.listen(0, r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (b: unknown) => fetch(`${base}/api/suppliers`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
    const v = (h: string, ix = 0) => ({ suppliers: ["addr_test1aaa", "addr_test1aaa", "addr_test1bbb"], recipientsHash: h, ref: { txHash: "ab".repeat(32), outputIndex: ix } });
    try {
      expect((await post(v("11".repeat(28)))).status).toBe(201);
      expect((await post(v("22".repeat(28), 1))).status).toBe(201);
      await post(v("22".repeat(28), 1)); // the same version again changes nothing
      const list = (await (await fetch(`${base}/api/suppliers`)).json()) as { recipientsHash: string; suppliers: string[] }[];
      expect(list.map((x) => x.recipientsHash)).toEqual(["22".repeat(28), "11".repeat(28)]);
      expect(list[0].suppliers).toEqual(["addr_test1aaa", "addr_test1bbb"]); // de-duplicated
      for (const bad of [
        { ...v("11".repeat(28)), suppliers: [] },
        { ...v("11".repeat(28)), suppliers: ["not-an-address"] },
        { ...v("zz"), },
        { ...v("11".repeat(28)), ref: { txHash: "nope", outputIndex: 0 } },
        { ...v("11".repeat(28)), ref: { txHash: "ab".repeat(32), outputIndex: -1 } },
      ]) {
        expect((await post(bad)).status).toBe(400);
      }
    } finally {
      server.close();
    }
  });
});

describe("labels", () => {
  it("stores, renames and clears display names, and rejects bad keys", async () => {
    const app = createApp({ store: new Store(), signatures: fake });
    const server = createServer((req, res) => void app(req, res));
    await new Promise<void>((r) => server.listen(0, r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const put = (b: unknown) => fetch(`${base}/api/labels`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
    const get = async () => (await (await fetch(`${base}/api/labels`)).json()) as Record<string, string>;
    const addr = "addr_test1qzxsgza332jwm8khv0smdwganqe73uqnqnfyx0weqc96uc7y3kft7yp5as545yek67wjkf59xmfh43kl4hnl38gkyyyq9e9mds";
    try {
      expect((await put({ key: addr, name: "  Acme Ltd " })).status).toBe(200);
      expect((await put({ key: K1, name: "Priya" })).status).toBe(200);
      expect(await get()).toEqual({ [addr]: "Acme Ltd", [K1]: "Priya" });
      await put({ key: addr, name: "Acme Limited" });
      expect((await get())[addr]).toBe("Acme Limited");
      await put({ key: addr, name: "" }); // an empty name clears it
      expect(await get()).toEqual({ [K1]: "Priya" });
      expect((await put({ key: "not a key", name: "x" })).status).toBe(400);
      expect((await put({ key: K1, name: "x".repeat(61) })).status).toBe(400);
    } finally {
      server.close();
    }
  });
});
