import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { MeshWallet } from "@meshsdk/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "./app.js";
import { CHALLENGE_MS, SESSION_MS, verifyMessage } from "./auth.js";
import { Store } from "./db.js";
import { meshSignatures } from "./signatures.js";

const demo = JSON.parse(readFileSync(new URL("../../../deployments/preprod.json", import.meta.url), "utf8"));

async function wallet() {
  const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await w.init();
  return { w, address: await w.getChangeAddress() };
}

describe("signing in with a wallet", () => {
  let server: Server;
  let base: string;
  let store: Store;
  let clock = 1_000_000;

  beforeEach(async () => {
    clock = 1_000_000;
    store = Store.memory();
    const app = createApp({ store, signatures: meshSignatures, now: () => clock, demoRecord: demo, signIn: true });
    server = createServer((req, res) => void app(req, res));
    await new Promise<void>((r) => server.listen(0, r));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  async function call(method: string, path: string, body?: unknown, token?: string) {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  }

  async function signIn(w: Awaited<ReturnType<typeof wallet>>) {
    const { message } = (await call("POST", "/api/session/challenge", {})).body;
    const signed = await w.w.signData(message, w.address);
    return { message, signed, res: await call("POST", "/api/session", { message, ...signed }) };
  }

  it("takes a real wallet signature, once", async () => {
    const me = await wallet();
    const { message, signed, res } = await signIn(me);
    expect(res.status).toBe(201);
    expect(res.body.keyHash).toMatch(/^[0-9a-f]{56}$/);
    // The same message cannot be used again, and another one's signature does not fit a new message.
    expect((await call("POST", "/api/session", { message, ...signed })).status).toBe(401);
    const next = (await call("POST", "/api/session/challenge", {})).body.message;
    expect((await call("POST", "/api/session", { message: next, ...signed })).status).toBe(401);
    expect(await verifyMessage(message, signed)).toBe(res.body.keyHash);
    expect(await verifyMessage(message + ".", signed)).toBeNull();
  });

  it("refuses a message signed too late", async () => {
    const me = await wallet();
    const { message } = (await call("POST", "/api/session/challenge", {})).body;
    const signed = await me.w.signData(message, me.address);
    clock += CHALLENGE_MS + 1;
    expect((await call("POST", "/api/session", { message, ...signed })).status).toBe(401);
  });

  it("lets only a desk's own people change it", async () => {
    const stranger = await wallet();
    const member = await wallet();
    const q = `?wallet=${demo.wallet.address}`;
    const label = { key: "a".repeat(56), name: "Mallory" };
    expect((await call("PUT", `/api/labels${q}`, label)).status).toBe(401);
    expect((await call("PUT", `/api/labels${q}`, label, "0".repeat(64))).status).toBe(401);
    const outsider = (await signIn(stranger)).res.body.token;
    expect((await call("PUT", `/api/labels${q}`, label, outsider)).status).toBe(403);
    expect((await call("POST", `/api/requests${q}`, {}, outsider)).status).toBe(403);
    expect((await call("GET", `/api/labels${q}`)).status).toBe(200);

    // Once the chain says this person approves for the desk, they can change it.
    const session = (await signIn(member)).res.body;
    await store.insertDesk({ id: "d1", wallet: demo.wallet.address, name: "Demo", approvers: [session.keyHash], threshold: 1, createdAt: "2026-12-13" });
    expect((await call("PUT", `/api/labels${q}`, label, session.token)).status).toBe(200);
    // Another desk's records stay closed to them through ids as well.
    expect((await call("PUT", "/api/desks/d1", { name: "Renamed" }, outsider)).status).toBe(403);
    expect((await call("POST", "/api/invoices", { deskId: "d1" }, outsider)).status).toBe(403);
    // The administrator named in the record is one of the desk's people too.
    expect((await call("PUT", "/api/desks/d1", { name: "Renamed" }, session.token)).status).toBe(200);

    clock += SESSION_MS + 1;
    expect((await call("PUT", `/api/labels${q}`, label, session.token)).status).toBe(401);
  });

  it("deletes a payment that was never sent, for the desk's people only", async () => {
    const member = (await signIn(await wallet())).res.body;
    const outsider = (await signIn(await wallet())).res.body.token;
    await store.insertDesk({ id: "d1", wallet: demo.wallet.address, name: "Demo", approvers: [member.keyHash], threshold: 1, createdAt: "2026-12-13" });
    const made = await call(
      "POST",
      "/api/invoices",
      { deskId: "d1", amount: "5", fileHash: "a".repeat(64), dueDate: "2026-12-20", supplierAddress: demo.roles.suppliers[0].address, invoiceNumber: "X-1" },
      member.token,
    );
    expect(made.status).toBe(201);
    const path = `/api/invoices/${made.body.id}`;
    expect((await call("DELETE", path)).status).toBe(401);
    expect((await call("DELETE", path, undefined, outsider)).status).toBe(403);
    expect((await call("DELETE", path, undefined, member.token)).status).toBe(200);
    expect((await call("GET", path)).status).toBe(404);
  });

  it("publishes a desk only for someone it names", async () => {
    const outsider = (await signIn(await wallet())).res.body.token;
    expect((await call("POST", "/api/deployments", { record: demo })).status).toBe(401);
    expect((await call("POST", "/api/deployments", { record: demo }, outsider)).status).toBe(403);
  });
});
