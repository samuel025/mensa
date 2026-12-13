import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "./app.js";
import { virtualAccountAddress } from "../virtualAccount.js";
import { readFileSync } from "node:fs";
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
    const app = createApp({ store: Store.memory(), signatures: fake, now: () => clock });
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

describe("desk versions", () => {
  it("stores a version, lists newest first, and rejects malformed input", async () => {
    const app = createApp({ store: Store.memory(), signatures: fake });
    const server = createServer((req, res) => void app(req, res));
    await new Promise<void>((r) => server.listen(0, r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (b: unknown) => fetch(`${base}/api/versions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
    const RULES = ["recipients", "assets", "tokenCap", "adaCap", "feeCap", "treasuryFee"];
    const v = (h: string, max = 500_000_000) => ({
      suppliers: ["addr_test1aaa", "addr_test1aaa", "addr_test1bbb"],
      limits: { tokenMax: max, adaMax: 50_000_000, maxFee: 3_000_000 },
      hashes: Object.fromEntries(RULES.map((k, i) => [k, i === 0 ? h : "aa".repeat(28)])),
      refs: Object.fromEntries(RULES.map((k, i) => [k, { txHash: "ab".repeat(32), outputIndex: i }])),
    });
    try {
      expect((await post(v("11".repeat(28)))).status).toBe(201);
      expect((await post(v("22".repeat(28), 400_000_000))).status).toBe(201);
      await post(v("22".repeat(28), 400_000_000)); // the same version again changes nothing
      const list = (await (await fetch(`${base}/api/versions`)).json()) as { hashes: Record<string, string>; suppliers: string[]; limits: { tokenMax: number } }[];
      expect(list.map((x) => x.hashes.recipients)).toEqual(["22".repeat(28), "11".repeat(28)]);
      expect(list[0].suppliers).toEqual(["addr_test1aaa", "addr_test1bbb"]); // de-duplicated
      expect(list[0].limits.tokenMax).toBe(400_000_000);
      const good = v("11".repeat(28));
      for (const bad of [
        { ...good, suppliers: Array.from({ length: 201 }, (_, i) => `addr_test1x${i}`) },
        { ...good, suppliers: ["not-an-address"] },
        { ...good, hashes: { ...good.hashes, tokenCap: "zz" } },
        { ...good, limits: { ...good.limits, tokenMax: -5 } },
        { ...good, limits: { ...good.limits, maxFee: 1.5 } },
        { ...good, refs: { ...good.refs, feeCap: { txHash: "nope", outputIndex: 0 } } },
        { ...good, refs: { ...good.refs, feeCap: { txHash: "ab".repeat(32), outputIndex: -1 } } },
        { ...good, refs: { ...good.refs, adaCap: undefined } },
      ]) {
        expect((await post(bad)).status).toBe(400);
      }
      // A paused desk has no suppliers; that is a valid version.
      expect((await post({ ...v("33".repeat(28)), suppliers: [] })).status).toBe(201);
    } finally {
      server.close();
    }
  });
});

describe("labels", () => {
  it("stores, renames and clears display names, and rejects bad keys", async () => {
    const app = createApp({ store: Store.memory(), signatures: fake });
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

describe("payment requests", () => {
  it("creates, lists and fetches a request, and rejects bad ones", async () => {
    const app = createApp({ store: Store.memory(), signatures: fake });
    const server = createServer((req, res) => void app(req, res));
    await new Promise<void>((r) => server.listen(0, r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (b: unknown) => fetch(`${base}/api/requests`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
    try {
      const made = await post({ customer: "Acme Ltd", reference: "INV-77", amount: "250000000", dueDate: "2026-12-31" });
      expect(made.status).toBe(201);
      const r = (await made.json()) as { id: string; customer: string; amount: string };
      expect(r).toMatchObject({ customer: "Acme Ltd", amount: "250000000" });
      expect(((await (await fetch(`${base}/api/requests/${r.id}`)).json()) as { reference: string }).reference).toBe("INV-77");
      expect(((await (await fetch(`${base}/api/requests`)).json()) as unknown[]).length).toBe(1);
      expect((await fetch(`${base}/api/requests/nope`)).status).toBe(404);
      for (const bad of [
        { customer: "A", reference: "R", amount: "0", dueDate: "2026-12-31" },
        { customer: "A", reference: "R", amount: "1.5", dueDate: "2026-12-31" },
        { customer: "A", reference: "R", amount: "5", dueDate: "tomorrow" },
        { customer: "", reference: "R", amount: "5", dueDate: "2026-12-31" },
      ]) {
        expect((await post(bad)).status).toBe(400);
      }
    } finally {
      server.close();
    }
  });
});

describe("several desks on one backend", () => {
  const record = JSON.parse(readFileSync(new URL("../../../deployments/preprod.json", import.meta.url), "utf8")) as {
    wallet: { address: string };
    roles: { admin: { keyHash: string }; approvers: { keyHash: string }[] };
    desk: { hashes: Record<string, string> };
  };
  const OTHER = "addr_test1wpfdc02rkmfyvh5kzzwwwk4kr2l9a8qa3g7feehl3ga022qez7f2d";

  async function withServer<T>(fn: (call: (m: string, p: string, b?: unknown) => Promise<{ status: number; body: any }>) => Promise<T>): Promise<T> {
    const app = createApp({ store: Store.memory(), signatures: fake });
    const server = createServer((req, res) => void app(req, res));
    await new Promise<void>((r) => server.listen(0, r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      return await fn(async (method, path, body) => {
        const res = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: res.status, body: await res.json() };
      });
    } finally {
      server.close();
    }
  }

  it("keeps each desk's requests, names, versions and desk record apart", async () => {
    await withServer(async (call) => {
      const mine = record.wallet.address;
      await call("POST", "/api/requests", { wallet: mine, customer: "Acme", reference: "R-1", amount: "5", dueDate: "2026-12-31" });
      await call("POST", "/api/requests", { wallet: OTHER, customer: "Globex", reference: "R-2", amount: "5", dueDate: "2026-12-31" });
      expect((await call("GET", `/api/requests?wallet=${mine}`)).body.map((r: { customer: string }) => r.customer)).toEqual(["Acme"]);
      expect((await call("GET", `/api/requests?wallet=${OTHER}`)).body.map((r: { customer: string }) => r.customer)).toEqual(["Globex"]);
      expect((await call("GET", "/api/requests")).body).toEqual([]);

      await call("PUT", `/api/labels?wallet=${mine}`, { key: K1, name: "Priya" });
      expect((await call("GET", `/api/labels?wallet=${mine}`)).body).toEqual({ [K1]: "Priya" });
      expect((await call("GET", `/api/labels?wallet=${OTHER}`)).body).toEqual({});

      await call("POST", "/api/desks", { wallet: mine, name: "Mine", approvers: [K1], threshold: 1 });
      expect((await call("GET", `/api/desks?wallet=${mine}`)).body).toHaveLength(1);
      expect((await call("GET", `/api/desks?wallet=${OTHER}`)).body).toHaveLength(0);

      // A request names the desk it belongs to, so a customer's link can find it.
      const r = (await call("GET", `/api/requests?wallet=${mine}`)).body[0];
      expect((await call("GET", `/api/requests/${r.id}`)).body.wallet).toBe(mine);
      expect((await call("GET", "/api/requests?wallet=not-an-address")).status).toBe(400);
    });
  });

  it("publishes a desk record once, serves it by wallet and by member, and refuses a bad one", async () => {
    await withServer(async (call) => {
      const made = await call("POST", "/api/deployments", { record });
      expect(made.status).toBe(201);
      expect((await call("POST", "/api/deployments", { record })).status).toBe(200); // same record again: fine
      const got = (await call("GET", `/api/deployments/${record.wallet.address}`)).body;
      expect(got.wallet).toBe(record.wallet.address);
      expect(got.record.desk.hashes).toEqual(record.desk.hashes);
      // Found by the administrator's key and by an approver's.
      expect((await call("GET", `/api/deployments?member=${record.roles.admin.keyHash}`)).body).toHaveLength(1);
      expect((await call("GET", `/api/deployments?member=${record.roles.approvers[1].keyHash}`)).body).toHaveLength(1);
      expect((await call("GET", `/api/deployments?member=${"00".repeat(28)}`)).body).toHaveLength(0);
      expect((await call("GET", "/api/deployments/addr_test1nope")).status).toBe(404);

      // A different record for the same wallet, or one whose scripts do not match its parameters, is refused.
      const edited = JSON.parse(JSON.stringify(record));
      edited.createdAt = "2000-01-01T00:00:00.000Z";
      expect((await call("POST", "/api/deployments", { record: edited })).status).toBe(409);
      const forged = JSON.parse(JSON.stringify(record));
      forged.wallet.address = OTHER;
      expect((await call("POST", "/api/deployments", { record: forged })).status).toBe(400);
      const lying = JSON.parse(JSON.stringify(record));
      lying.desk.hashes.recipients = "00".repeat(28);
      expect((await call("POST", "/api/deployments", { record: lying })).status).toBe(400);
      expect((await call("POST", "/api/deployments", { record: { network: "mainnet" } })).status).toBe(400);
    });
  });
});

describe("changes waiting for administrators", () => {
  const WALLET = "addr_test1wrucyxr06e3adj3h3w7dmplfy5pv6rkfmvap5dneclqxyvqjqzeqw";
  let server: Server;
  let base: string;

  beforeEach(async () => {
    const store = Store.memory();
    // Only the administrator fields matter here; publishing checks the rest of a record.
    const shared = { threshold: 2, keyHashes: [K1, K2, K3], creator: K1, setupEndsSlot: "1000" };
    await store.insertDeployment({ wallet: WALLET, record: { roles: { admin: { keyHash: K1, shared } } }, adminKey: K1, memberKeys: [K1, K2, K3], createdAt: "2026-12-12T00:00:00Z" });
    const app = createApp({ store, signatures: fake });
    server = createServer((req, res) => void app(req, res));
    await new Promise<void>((r) => server.listen(0, r));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  async function call(method: string, path: string, body?: unknown) {
    const res = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  }
  const propose = (over: object = {}) =>
    call("POST", `/api/proposals?wallet=${WALLET}`, { kind: "rules", change: { suppliers: [] }, unsignedTx: TX, signers: [K1, K2], createdBy: K1, ...over });

  it("collects the asked signatures and then hands back the signed transaction", async () => {
    const made = await propose();
    expect(made.status).toBe(201);
    const id = made.body.id as string;
    const approve = (key: string) => call("POST", `/api/proposals/${id}/approvals`, { witness: witnessOf(TX, key) });

    expect((await approve(K3)).status).toBe(403); // an administrator, but not one this transaction asks for
    expect((await approve(K1)).body.signed).toEqual([K1]);
    expect((await approve(K1)).status).toBe(409);
    expect((await call("GET", `/api/proposals/${id}/signed`)).body.complete).toBe(false);
    await approve(K2);
    expect((await call("GET", `/api/proposals/${id}/signed`)).body.complete).toBe(true);
    const listed = (await call("GET", `/api/proposals?wallet=${WALLET}`)).body;
    expect(listed).toHaveLength(1);
    expect(listed[0]).not.toHaveProperty("witnesses");

    expect((await call("POST", `/api/proposals/${id}/submitted`, { txHash: "ab".repeat(32) })).body.status).toBe("submitted");
    expect((await call("POST", `/api/proposals/${id}/cancel`, {})).status).toBe(409);
  });

  it("refuses a proposal too few or the wrong people would sign", async () => {
    expect((await propose({ signers: [K1] })).status).toBe(400);
    expect((await propose({ signers: [K1, OUTSIDER] })).status).toBe(400);
    expect((await propose({ createdBy: K3 })).status).toBe(400);
    expect((await propose({ kind: "payment" })).status).toBe(400);
    expect((await call("POST", "/api/proposals?wallet=addr_test1qqqqqqqqqqqqqqqqqqqqqqqq", {})).status).toBe(404);
    for (let i = 0; i < 10; i++) expect((await propose()).status).toBe(201);
    expect((await propose()).status).toBe(429);
  });
});

describe("team re-read", () => {
  it("takes the approvers from the chain, never from the request", async () => {
    const onChain = { members: ["aa".repeat(28), "bb".repeat(28)], threshold: 2 };
    const app = createApp({ store: Store.memory(), signatures: fake, teamOf: async () => onChain, demoRecord: { roles: { admin: { keyHash: "cc".repeat(28) } } } as never });
    const server = createServer((req, res) => void app(req, res));
    await new Promise<void>((r) => server.listen(0, r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const send = (path: string, body?: unknown) => fetch(base + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    try {
      await send("/api/desks", { name: "Accounts", approvers: ["dd".repeat(28)], threshold: 1 });
      const res = await send("/api/desks/team", { approvers: ["ee".repeat(28)], threshold: 1 });
      expect(await res.json()).toEqual(onChain);
      const [desk] = (await (await send("/api/desks")).json()) as { approvers: string[]; threshold: number }[];
      expect(desk).toMatchObject({ approvers: onChain.members, threshold: 2 });
      expect((await send("/api/desks/team?wallet=addr_test1unknown0000000000000000000000000000000000", {})).status).toBe(404);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe("virtual accounts", () => {
  it("lets the holder of a desk's secret key create an account per order, and nobody else", async () => {
    const record = JSON.parse(readFileSync(new URL("../../../deployments/preprod.json", import.meta.url), "utf8"));
    const app = createApp({ store: Store.memory(), signatures: fake, demoRecord: record });
    const wallet = record.wallet.address;
    const server = createServer((req, res) => void app(req, res));
    await new Promise<void>((r) => server.listen(0, r));
    const base = `http://localhost:${(server.address() as AddressInfo).port}`;
    const post = async (path: string, body: Record<string, unknown>, token?: string) => {
      const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
      const out = (await res.json()) as Record<string, string>;
      if (!res.ok) throw new Error(out.error);
      return out;
    };

    const { key } = await post("/api/accounts/key", { wallet });
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    await expect(post("/api/accounts", { order: "A-1", amount: "25000000" })).rejects.toThrow("secret key");
    await expect(post("/api/accounts", { order: "A-1", amount: "25000000" }, "0".repeat(64))).rejects.toThrow("secret key");

    const made = await post("/api/accounts", { order: "A-1", amount: "25000000" }, key);
    expect(made.address).toBe(virtualAccountAddress(record.desk.config, "A-1"));
    expect((await post("/api/accounts", { order: "A-1", amount: "25000000" }, key)).address).toBe(made.address);
    await expect(post("/api/accounts", { order: "A-1", amount: "1" }, key)).rejects.toThrow("different amount");
    await expect(post("/api/accounts", { order: "has space", amount: "1" }, key)).rejects.toThrow("order must be");
    expect((await post("/api/accounts", { order: "A-2", amount: "1000000" }, key)).address).not.toBe(made.address);

    const listed = (await (await fetch(`${base}/api/accounts?wallet=${wallet}`)).json()) as { order: string }[];
    expect(listed.map((a) => a.order).sort()).toEqual(["A-1", "A-2"]);

    // An address a checkout page asked for takes the price the desk's own key gives it.
    await post(`/api/accounts/checkout?wallet=${wallet}`, { order: "A-9" });
    expect((await post("/api/accounts", { order: "A-9", amount: "5000000" }, key)).amount).toBe("5000000");

    // A new key retires the old one.
    await post("/api/accounts/key", { wallet });
    await expect(post("/api/accounts", { order: "A-3", amount: "1" }, key)).rejects.toThrow("secret key");
    await new Promise<void>((r) => server.close(() => r()));
  });
});

describe("sending to an address from a payment page", () => {
  it("gives a buyer with no sign-in an address, takes no price from a checkout link, and lets the desk set it", async () => {
    const record = JSON.parse(readFileSync(new URL("../../../deployments/preprod.json", import.meta.url), "utf8"));
    const store = Store.memory();
    const wallet = record.wallet.address;
    await store.insertRequest({ id: "req-1", wallet, customer: "Ada", reference: "INV-7", amount: "9000000", unit: record.asset.unit, dueDate: "2026-12-31", createdAt: new Date(0).toISOString() });
    const app = createApp({ store, signatures: fake, demoRecord: record, signIn: true });
    const server = createServer((req, res) => void app(req, res));
    await new Promise<void>((r) => server.listen(0, r));
    const base = `http://localhost:${(server.address() as AddressInfo).port}`;
    const post = async (path: string, body: Record<string, unknown>) => {
      const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: res.status, ...((await res.json()) as Record<string, string>) };
    };
    try {
      // A payment link: the price is the stored request's, never the caller's.
      expect(await post("/api/requests/req-1/account", { amount: "1" })).toMatchObject({ status: 200, order: "req-1", amount: "9000000", address: virtualAccountAddress(record.desk.config, "req-1") });
      // A checkout: an address, and no price recorded.
      expect(await post(`/api/accounts/checkout?wallet=${wallet}`, { order: "SHOP-1", amount: "1" })).toMatchObject({ status: 200, address: virtualAccountAddress(record.desk.config, "SHOP-1") });
      expect((await store.getAccount(wallet, "SHOP-1"))?.amount).toBe("0");
      expect((await post(`/api/accounts/checkout?wallet=${wallet}`, { order: "no spaces" })).status).toBe(400);
      expect((await post("/api/requests/none/account", {})).status).toBe(404);
      // Everything else still needs a sign-in or the desk's key.
      expect((await post("/api/requests", { customer: "x" })).status).toBe(401);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe("test money", () => {
  // Any well-formed key address on the test network: the demo desk's treasury.
  const address = JSON.parse(readFileSync(new URL("../../../deployments/preprod.json", import.meta.url), "utf8")).roles.treasury.address as string;

  it("needs no sign-in, sends once per wallet, and refuses other addresses", async () => {
    let clock = 1_000_000;
    let fail = true;
    const sent: string[] = [];
    const faucet = async (to: string) => {
      if (fail) throw new Error("network down");
      sent.push(to);
      return "tx";
    };
    const app = createApp({ store: Store.memory(), signatures: fake, signIn: true, now: () => clock, faucet });
    const server = createServer((req, res) => void app(req, res));
    await new Promise<void>((r) => server.listen(0, r));
    const ask = async (to: string) => (await fetch(`http://localhost:${(server.address() as AddressInfo).port}/api/faucet`, { method: "POST", body: JSON.stringify({ address: to }) })).status;
    try {
      expect(await ask("addr1qnotatestaddress")).toBe(400);
      expect(await ask("addr_test1nonsense")).toBe(400);
      expect(await ask(address)).toBe(503); // a failed send does not use up the wallet's turn
      fail = false;
      expect(await ask(address)).toBe(201);
      expect(await ask(address)).toBe(429);
      clock += 11 * 60_000;
      expect(await ask(address)).toBe(201);
      expect(sent).toEqual([address, address]);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
