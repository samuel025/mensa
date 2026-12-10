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

export type SupplierVersionRow = {
  recipientsHash: string;
  suppliers: string[];
  ref: { txHash: string; outputIndex: number };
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
CREATE TABLE IF NOT EXISTS supplier_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipients_hash TEXT NOT NULL,
  suppliers TEXT NOT NULL,
  ref_tx_hash TEXT NOT NULL,
  ref_output_index INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (recipients_hash, ref_tx_hash, ref_output_index)
);
CREATE TABLE IF NOT EXISTS labels (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  updated_at TEXT NOT NULL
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

export class Store {
  readonly db: DatabaseSyncType;

  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
    this.db.exec(SCHEMA);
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

  // ------------------------------------------------------------ labels
  // Display names for addresses and key hashes ("Acme Ltd", "Priya"). They only
  // make screens readable; nothing that moves money ever reads them.

  setLabel(key: string, name: string, at: string): void {
    this.db
      .prepare("INSERT INTO labels (key, name, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at")
      .run(key, name, at);
  }

  deleteLabel(key: string): void {
    this.db.prepare("DELETE FROM labels WHERE key = ?").run(key);
  }

  labels(): Record<string, string> {
    const rows = this.db.prepare("SELECT key, name FROM labels").all() as { key: string; name: string }[];
    return Object.fromEntries(rows.map((r) => [r.key, r.name]));
  }

  // ------------------------------------------------- supplier versions
  // Every supplier-list change the admin has made, kept so a screen can show the
  // list and a payment can find the reference output. The chain is the authority:
  // readers check each version against the wallet's script hashes before using it.

  insertSupplierVersion(v: SupplierVersionRow): void {
    this.db
      .prepare("INSERT OR IGNORE INTO supplier_versions (recipients_hash, suppliers, ref_tx_hash, ref_output_index, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(v.recipientsHash, JSON.stringify(v.suppliers), v.ref.txHash, v.ref.outputIndex, v.createdAt);
  }

  /** Newest first. */
  listSupplierVersions(limit = 50): SupplierVersionRow[] {
    return (
      this.db.prepare("SELECT * FROM supplier_versions ORDER BY id DESC LIMIT ?").all(limit) as Row[]
    ).map((r) => ({
      recipientsHash: r.recipients_hash as string,
      suppliers: JSON.parse(r.suppliers as string) as string[],
      ref: { txHash: r.ref_tx_hash as string, outputIndex: Number(r.ref_output_index) },
      createdAt: r.created_at as string,
    }));
  }

  // ------------------------------------------------------------- desks

  insertDesk(d: Desk): void {
    this.db
      .prepare("INSERT INTO desks (id, name, approvers, threshold, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(d.id, d.name, JSON.stringify(d.approvers), d.threshold, d.createdAt);
  }

  getDesk(id: string): Desk | undefined {
    const r = this.db.prepare("SELECT * FROM desks WHERE id = ?").get(id) as Row | undefined;
    return r && deskOf(r);
  }

  listDesks(): Desk[] {
    return (this.db.prepare("SELECT * FROM desks ORDER BY created_at").all() as Row[]).map(deskOf);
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
