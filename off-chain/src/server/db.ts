import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";

// `node:sqlite` is loaded through `require` because Vite (used by the test
// runner) does not know it as a built-in module.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

// SQLite storage for the signature backend. The backend only stores invoices
// and witness sets and merges them; it holds no private keys and has no
// authority over the wallet (the chain enforces every rule).

export type Desk = {
  id: string;
  /** The desk's wallet address; blank for a desk made before desks were told apart. */
  wallet: string;
  name: string;
  approvers: string[];
  threshold: number;
  createdAt: string;
};

export type InvoiceStatus =
  | "registered" // invoice stored, no transaction attached yet
  | "awaiting_approval" // transaction attached, signatures being collected
  | "ready" // every required signer has signed; anyone may submit
  | "paid"; // submitted; txHash recorded

export type Invoice = {
  id: string;
  deskId: string;
  invoiceNumber: string;
  fileHash: string;
  supplierAddress: string;
  amount: string; // token units as a decimal string
  dueDate: string; // YYYY-MM-DD
  status: InvoiceStatus;
  unsignedTx: string | null;
  requiredSigners: string[];
  validUntil: number | null; // POSIX ms the attached transaction expires
  txHash: string | null;
  createdAt: string;
};

/** A change to the desk's rules, kept as the complete state after it. Untrusted: readers check it against the chain. */
export type DeskVersionRow = {
  suppliers: string[];
  limits: { tokenMax: number; adaMax: number; maxFee: number };
  tokenPrevious?: string;
  hashes: Record<string, string>;
  refs: Record<string, { txHash: string; outputIndex: number }>;
  createdAt: string;
};

export type Approval = {
  invoiceId: string;
  keyHash: string;
  witness: string;
  createdAt: string;
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS desks (
  id TEXT PRIMARY KEY,
  wallet TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  approvers TEXT NOT NULL,
  threshold INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  desk_id TEXT NOT NULL REFERENCES desks(id),
  invoice_number TEXT NOT NULL,
  file_hash TEXT NOT NULL,
  supplier_address TEXT NOT NULL,
  amount TEXT NOT NULL,
  due_date TEXT NOT NULL,
  status TEXT NOT NULL,
  unsigned_tx TEXT,
  required_signers TEXT NOT NULL DEFAULT '[]',
  valid_until INTEGER,
  tx_hash TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (desk_id, invoice_number),
  UNIQUE (desk_id, file_hash)
);
CREATE TABLE IF NOT EXISTS approvals (
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  key_hash TEXT NOT NULL,
  witness TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (invoice_id, key_hash)
);
CREATE TABLE IF NOT EXISTS desk_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wallet TEXT NOT NULL DEFAULT '',
  fingerprint TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  wallet TEXT NOT NULL DEFAULT '',
  customer TEXT NOT NULL,
  reference TEXT NOT NULL,
  amount TEXT NOT NULL,
  due_date TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS labels (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS desk_labels (
  wallet TEXT NOT NULL,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (wallet, key)
);
CREATE TABLE IF NOT EXISTS deployments (
  wallet TEXT PRIMARY KEY,
  record TEXT NOT NULL,
  admin_key TEXT NOT NULL,
  member_keys TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  invoice_id TEXT,
  event TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
`;

type Row = Record<string, unknown>;

export type PaymentRequest = { id: string; wallet: string; customer: string; reference: string; amount: string; dueDate: string; createdAt: string };

/** A desk's deployment record as published for others to join; untrusted until read against the chain. */
export type PublishedDeployment = { wallet: string; record: unknown; adminKey: string; memberKeys: string[]; createdAt: string };

export class Store {
  readonly db: DatabaseSyncType;

  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
    this.db.exec(SCHEMA);
    // A database made before desks were told apart gains the column; its rows keep a blank wallet.
    for (const table of ["desks", "desk_versions", "requests"]) {
      const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
      if (!cols.some((c) => c.name === "wallet")) this.db.exec(`ALTER TABLE ${table} ADD COLUMN wallet TEXT NOT NULL DEFAULT ''`);
    }
  }

  close(): void {
    this.db.close();
  }

  log(invoiceId: string | null, event: string, detail = ""): void {
    this.db
      .prepare("INSERT INTO audit_log (at, invoice_id, event, detail) VALUES (?, ?, ?, ?)")
      .run(new Date().toISOString(), invoiceId, event, detail);
  }

  auditLog(invoiceId: string): { at: string; event: string; detail: string }[] {
    return this.db
      .prepare("SELECT at, event, detail FROM audit_log WHERE invoice_id = ? ORDER BY id")
      .all(invoiceId) as { at: string; event: string; detail: string }[];
  }

  // ---------------------------------------------------- payment requests
  // What a customer is asked to pay the desk. Whether it has been paid is read
  // from the chain, never from here.

  insertRequest(r: PaymentRequest): void {
    this.db
      .prepare("INSERT INTO requests (id, wallet, customer, reference, amount, due_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(r.id, r.wallet, r.customer, r.reference, r.amount, r.dueDate, r.createdAt);
  }

  private requestOf(row: { id: string; wallet: string; customer: string; reference: string; amount: string; due_date: string; created_at: string }): PaymentRequest {
    return { id: row.id, wallet: row.wallet, customer: row.customer, reference: row.reference, amount: row.amount, dueDate: row.due_date, createdAt: row.created_at };
  }

  getRequest(id: string): PaymentRequest | undefined {
    const row = this.db.prepare("SELECT * FROM requests WHERE id = ?").get(id) as Parameters<Store["requestOf"]>[0] | undefined;
    return row ? this.requestOf(row) : undefined;
  }

  listRequests(wallet = ""): PaymentRequest[] {
    const rows = this.db.prepare("SELECT * FROM requests WHERE wallet = ? ORDER BY created_at DESC").all(wallet) as Parameters<Store["requestOf"]>[0][];
    return rows.map((r) => this.requestOf(r));
  }

  // ------------------------------------------------------------ labels
  // Display names for addresses and key hashes ("Acme Ltd", "Priya"). They only
  // make screens readable; nothing that moves money ever reads them.

  setLabel(wallet: string, key: string, name: string, at: string): void {
    this.db
      .prepare(
        "INSERT INTO desk_labels (wallet, key, name, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(wallet, key) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at",
      )
      .run(wallet, key, name, at);
  }

  deleteLabel(wallet: string, key: string): void {
    this.db.prepare("DELETE FROM desk_labels WHERE wallet = ? AND key = ?").run(wallet, key);
  }

  labels(wallet = ""): Record<string, string> {
    const rows = this.db.prepare("SELECT key, name FROM desk_labels WHERE wallet = ?").all(wallet) as { key: string; name: string }[];
    return Object.fromEntries(rows.map((r) => [r.key, r.name]));
  }

  // ------------------------------------------------------ desk versions
  // Every change the admin has made to the supplier list or limits, kept so a
  // screen can show it and a payment can find the reference outputs. The chain is
  // the authority: readers check each version against the wallet's script hashes
  // before using it.

  insertDeskVersion(fingerprint: string, v: DeskVersionRow, wallet = ""): void {
    this.db
      .prepare("INSERT OR IGNORE INTO desk_versions (wallet, fingerprint, payload, created_at) VALUES (?, ?, ?, ?)")
      .run(wallet, fingerprint, JSON.stringify(v), v.createdAt);
  }

  /** Newest first. */
  listDeskVersions(limit = 50, wallet = ""): DeskVersionRow[] {
    return (this.db.prepare("SELECT payload FROM desk_versions WHERE wallet = ? ORDER BY id DESC LIMIT ?").all(wallet, limit) as Row[]).map(
      (r) => JSON.parse(r.payload as string) as DeskVersionRow,
    );
  }

  // ------------------------------------------------------------- desks

  insertDesk(d: Desk): void {
    this.db
      .prepare("INSERT INTO desks (id, wallet, name, approvers, threshold, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(d.id, d.wallet, d.name, JSON.stringify(d.approvers), d.threshold, d.createdAt);
  }

  getDesk(id: string): Desk | undefined {
    const r = this.db.prepare("SELECT * FROM desks WHERE id = ?").get(id) as Row | undefined;
    return r && deskOf(r);
  }

  listDesks(wallet = ""): Desk[] {
    return (this.db.prepare("SELECT * FROM desks WHERE wallet = ? ORDER BY created_at").all(wallet) as Row[]).map(deskOf);
  }

  // ------------------------------------------------------- deployments
  // The record of a desk someone made from the app, so the people they invite can open it.
  // Public chain data only; the server checks it is consistent, never that it is genuine.

  insertDeployment(d: PublishedDeployment): void {
    this.db
      .prepare("INSERT INTO deployments (wallet, record, admin_key, member_keys, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(d.wallet, JSON.stringify(d.record), d.adminKey, JSON.stringify(d.memberKeys), d.createdAt);
  }

  private deploymentOf(r: Row): PublishedDeployment {
    return {
      wallet: String(r.wallet),
      record: JSON.parse(String(r.record)),
      adminKey: String(r.admin_key),
      memberKeys: JSON.parse(String(r.member_keys)) as string[],
      createdAt: String(r.created_at),
    };
  }

  getDeployment(wallet: string): PublishedDeployment | undefined {
    const r = this.db.prepare("SELECT * FROM deployments WHERE wallet = ?").get(wallet) as Row | undefined;
    return r && this.deploymentOf(r);
  }

  /** Desks that name this key as administrator or approver, newest first. */
  deploymentsFor(keyHash: string): PublishedDeployment[] {
    return (this.db.prepare("SELECT * FROM deployments ORDER BY created_at DESC").all() as Row[])
      .map((r) => this.deploymentOf(r))
      .filter((d) => d.adminKey === keyHash || d.memberKeys.includes(keyHash));
  }

  countDeployments(): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM deployments").get() as Row).n);
  }

  // ---------------------------------------------------------- invoices

  insertInvoice(i: Invoice): void {
    this.db
      .prepare(
        `INSERT INTO invoices (id, desk_id, invoice_number, file_hash, supplier_address, amount,
           due_date, status, unsigned_tx, required_signers, valid_until, tx_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        i.id, i.deskId, i.invoiceNumber, i.fileHash, i.supplierAddress, i.amount, i.dueDate,
        i.status, i.unsignedTx, JSON.stringify(i.requiredSigners), i.validUntil, i.txHash, i.createdAt,
      );
  }

  getInvoice(id: string): Invoice | undefined {
    const r = this.db.prepare("SELECT * FROM invoices WHERE id = ?").get(id) as Row | undefined;
    return r && invoiceOf(r);
  }

  listInvoices(deskId?: string): Invoice[] {
    const rows = deskId
      ? this.db.prepare("SELECT * FROM invoices WHERE desk_id = ? ORDER BY created_at DESC").all(deskId)
      : this.db.prepare("SELECT * FROM invoices ORDER BY created_at DESC").all();
    return (rows as Row[]).map(invoiceOf);
  }

  attachTx(id: string, unsignedTx: string, requiredSigners: string[], validUntil: number): void {
    this.db
      .prepare(
        "UPDATE invoices SET unsigned_tx = ?, required_signers = ?, valid_until = ?, status = 'awaiting_approval' WHERE id = ?",
      )
      .run(unsignedTx, JSON.stringify(requiredSigners), validUntil, id);
  }

  setStatus(id: string, status: InvoiceStatus, txHash?: string): void {
    this.db
      .prepare("UPDATE invoices SET status = ?, tx_hash = COALESCE(?, tx_hash) WHERE id = ?")
      .run(status, txHash ?? null, id);
  }

  /** Forget the attached transaction and its signatures (it expired or is being rebuilt). */
  resetTx(id: string): void {
    this.db.prepare("DELETE FROM approvals WHERE invoice_id = ?").run(id);
    this.db
      .prepare(
        "UPDATE invoices SET unsigned_tx = NULL, required_signers = '[]', valid_until = NULL, status = 'registered' WHERE id = ?",
      )
      .run(id);
  }

  // --------------------------------------------------------- approvals

  insertApproval(a: Approval): void {
    this.db
      .prepare("INSERT INTO approvals (invoice_id, key_hash, witness, created_at) VALUES (?, ?, ?, ?)")
      .run(a.invoiceId, a.keyHash, a.witness, a.createdAt);
  }

  approvals(invoiceId: string): Approval[] {
    return (
      this.db
        .prepare("SELECT * FROM approvals WHERE invoice_id = ? ORDER BY created_at")
        .all(invoiceId) as Row[]
    ).map((r) => ({
      invoiceId: String(r.invoice_id),
      keyHash: String(r.key_hash),
      witness: String(r.witness),
      createdAt: String(r.created_at),
    }));
  }
}

function deskOf(r: Row): Desk {
  return {
    id: String(r.id),
    wallet: String(r.wallet ?? ""),
    name: String(r.name),
    approvers: JSON.parse(String(r.approvers)) as string[],
    threshold: Number(r.threshold),
    createdAt: String(r.created_at),
  };
}

function invoiceOf(r: Row): Invoice {
  return {
    id: String(r.id),
    deskId: String(r.desk_id),
    invoiceNumber: String(r.invoice_number),
    fileHash: String(r.file_hash),
    supplierAddress: String(r.supplier_address),
    amount: String(r.amount),
    dueDate: String(r.due_date),
    status: String(r.status) as InvoiceStatus,
    unsignedTx: (r.unsigned_tx as string | null) ?? null,
    requiredSigners: JSON.parse(String(r.required_signers)) as string[],
    validUntil: r.valid_until === null ? null : Number(r.valid_until),
    txHash: (r.tx_hash as string | null) ?? null,
    createdAt: String(r.created_at),
  };
}
