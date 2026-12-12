import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

import { type Invoice, Store } from "./db.js";

// The same checks run against both engines, so the hosted database (Postgres) behaves like the local one (SQLite).
const engines: [string, () => Promise<Store>][] = [
  ["sqlite", async () => Store.memory()],
  ["postgres", async () => Store.fromPg(new PGlite() as never)],
];

const W = "addr_test1wexample";
const invoice = (id: string): Invoice => ({
  id, deskId: "d1", invoiceNumber: `INV-${id}`, fileHash: id.repeat(64), supplierAddress: "addr_test1x", amount: "10000000", unit: "",
  dueDate: "2026-12-26", status: "registered", unsignedTx: null, requiredSigners: [], validUntil: null, txHash: null, createdAt: `2026-12-12T00:00:0${id}Z`,
});

describe.each(engines)("the store on %s", (_name, make) => {
  it("keeps desks, requests, labels and versions apart by wallet", async () => {
    const s = await make();
    await s.insertDesk({ id: "d1", wallet: W, name: "Rem co.", approvers: ["aa"], threshold: 1, createdAt: "2026-12-12T00:00:00Z" });
    expect((await s.listDesks(W))[0]).toMatchObject({ name: "Rem co.", approvers: ["aa"], threshold: 1 });
    expect(await s.listDesks("other")).toEqual([]);
    await s.renameDesk("d1", "Rem and co.");
    expect((await s.getDesk("d1"))?.name).toBe("Rem and co.");

    await s.insertRequest({ id: "r1", wallet: W, customer: "Acme", reference: "INV-1", amount: "5", unit: "", dueDate: "2026-12-30", createdAt: "2026-12-12T00:00:00Z" });
    expect((await s.getRequest("r1"))?.customer).toBe("Acme");
    expect(await s.listRequests("other")).toEqual([]);

    await s.setLabel(W, "k", "Priya", "t1");
    await s.setLabel(W, "k", "Priya R", "t2");
    expect(await s.labels(W)).toEqual({ k: "Priya R" });
    await s.deleteLabel(W, "k");
    expect(await s.labels(W)).toEqual({});

    const row = { createdAt: "t", suppliers: [] } as never;
    await s.insertDeskVersion("fp", row, W);
    await s.insertDeskVersion("fp", row, W); // the same version twice is stored once
    expect(await s.listDeskVersions(10, W)).toHaveLength(1);
    await s.close();
  });

  it("moves an invoice through its states and keeps approvals", async () => {
    const s = await make();
    await s.insertDesk({ id: "d1", wallet: W, name: "Rem co.", approvers: ["aa"], threshold: 1, createdAt: "2026-12-12T00:00:00Z" });
    await s.insertInvoice(invoice("1"));
    await s.insertInvoice(invoice("2"));
    expect((await s.listInvoices("d1")).map((i) => i.id)).toEqual(["2", "1"]);
    await s.attachTx("1", "cbor", ["aa", "bb"], 123456789012);
    const got = await s.getInvoice("1");
    expect(got).toMatchObject({ status: "awaiting_approval", unsignedTx: "cbor", requiredSigners: ["aa", "bb"], validUntil: 123456789012 });
    await s.insertApproval({ invoiceId: "1", keyHash: "aa", witness: "w1", createdAt: "t1" });
    await expect(s.insertApproval({ invoiceId: "1", keyHash: "aa", witness: "w1", createdAt: "t2" })).rejects.toThrow();
    expect((await s.approvals("1")).map((a) => a.keyHash)).toEqual(["aa"]);
    await s.setStatus("1", "paid", "txhash");
    expect(await s.getInvoice("1")).toMatchObject({ status: "paid", txHash: "txhash" });
    await s.resetTx("1");
    expect(await s.approvals("1")).toEqual([]);
    expect(await s.getInvoice("1")).toMatchObject({ status: "registered", unsignedTx: null, validUntil: null });
    await s.log("1", "x", "y");
    expect((await s.auditLog("1"))[0]).toMatchObject({ event: "x", detail: "y" });
    await s.close();
  });

  it("stores published desks and finds them by member", async () => {
    const s = await make();
    await s.insertDeployment({ wallet: W, record: { a: 1 }, adminKey: "ad", memberKeys: ["m1", "m2"], createdAt: "2026-12-12T00:00:00Z" });
    expect((await s.getDeployment(W))?.record).toEqual({ a: 1 });
    expect((await s.deploymentsFor("m2")).map((d) => d.wallet)).toEqual([W]);
    expect(await s.deploymentsFor("nobody")).toEqual([]);
    expect(await s.countDeployments()).toBe(1);
    await expect(s.insertDeployment({ wallet: W, record: {}, adminKey: "ad", memberKeys: [], createdAt: "t" })).rejects.toThrow();
    await s.close();
  });
});

describe("desk versions", () => {
  it("lets a later labelling of the same scripts win, but never new references", async () => {
    const store = Store.memory();
    const row = (suppliers: string[], txHash: string, createdAt: string) => ({ suppliers, limits: { tokenMax: 1, adaMax: 1, maxFee: 1 }, hashes: {}, refs: { recipients: { txHash, outputIndex: 0 } }, createdAt });
    await store.insertDeskVersion("A", row(["addr_one"], "aa", "1"));
    await store.insertDeskVersion("B", row(["addr_two"], "bb", "2"));
    await store.insertDeskVersion("A", row(["addr_other"], "cc", "3"));
    expect((await store.listDeskVersions()).map((v) => v.suppliers[0])).toEqual(["addr_two", "addr_one"]);
    await store.insertDeskVersion("A", row(["addr_three"], "aa", "4"));
    expect((await store.listDeskVersions()).map((v) => v.suppliers[0])).toEqual(["addr_three", "addr_two"]);
  });
});
