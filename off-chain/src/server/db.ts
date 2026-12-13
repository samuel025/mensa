import type { BatchLine } from "../batch.js";
import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";

// Storage for the signature backend. The backend only stores invoices and witness
// sets and merges them; it holds no private keys and has no authority over the
// wallet (the chain enforces every rule).
//
// Two engines sit behind one `Store`: SQLite (a file or memory; local use and tests) and
// Postgres (a hosted database that survives restarts, chosen by DATABASE_URL). The
// queries are written once, in the subset of SQL both understand, over a tiny `Db`.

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
  /** A batch payment's lines; `amount` is their total and `supplierAddress` the first of them. */
  lines?: BatchLine[] | null;
  /** Which of the desk's currencies, as policy id + asset name; blank means its main one. */
  unit: string;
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
  payers?: string[];
  suppliers: string[];
  limits: { tokenMax: number; adaMax: number; maxFee: number; tokenMax2?: number };
  tokenPrevious?: string;
  tokenPrevious2?: string;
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
  valid_until BIGINT,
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
  id @@SERIAL@@,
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
CREATE TABLE IF NOT EXISTS account_keys (
  wallet TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS accounts (
  wallet TEXT NOT NULL,
  order_id TEXT NOT NULL,
  amount TEXT NOT NULL,
  address TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (wallet, order_id)
);
CREATE TABLE IF NOT EXISTS webhooks (
  wallet TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  secret TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS webhook_events (
  wallet TEXT NOT NULL,
  event_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT '',
  next_at BIGINT NOT NULL,
  delivered_at BIGINT,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (wallet, event_id)
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY,
  wallet TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log (
  id @@SERIAL@@,
  at TEXT NOT NULL,
  invoice_id TEXT,
  event TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
`;


export type PaymentRequest = { id: string; wallet: string; customer: string; reference: string; amount: string; unit: string; dueDate: string; createdAt: string };

/** An address made for one order. What arrived there is read from the chain, never from here. */
export type Account = { wallet: string; order: string; amount: string; address: string; createdAt: string };

export type Webhook = { wallet: string; url: string; secret: string; createdAt: string };
export type StoredEvent = { wallet: string; eventId: string; payload: string; attempts: number; status: string; deliveredAt: number | null; createdAt: number };

/** A desk's deployment record as published for others to join; untrusted until read against the chain. */
export type PublishedDeployment = { wallet: string; record: unknown; adminKey: string; memberKeys: string[]; createdAt: string };

/**
 * An administrator transaction waiting for the other people who must sign it.
 * `change` describes it for the screen; co-signers check the transaction itself
 * against that description before signing.
 */
export type Proposal = {
  id: string;
  wallet: string;
  kind: "rules" | "team" | "team-apply" | "close" | "recover";
  /** The rules change, for kind "rules"; null otherwise. */
  change: Record<string, unknown> | null;
  unsignedTx: string;
  signers: string[];
  /** Witness set per signer, as their wallet returned it. */
  witnesses: Record<string, string>;
  createdBy: string;
  createdAt: string;
  status: "open" | "submitted" | "cancelled";
  txHash: string | null;
};

type Row = Record<string, unknown>;

/** The two things a query needs. `?` marks a parameter in both engines (Postgres gets `$1…`). */
type Db = {
  run(sql: string, params?: unknown[]): Promise<void>;
  all(sql: string, params?: unknown[]): Promise<Row[]>;
  close(): Promise<void>;
};

const sqliteDb = (path: string): Db => {
  // `node:sqlite` is loaded through `require` because Vite (used by the test
  // runner) does not know it as a built-in module.
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  const db: DatabaseSyncType = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
  db.exec(SCHEMA.replaceAll("@@SERIAL@@", "INTEGER PRIMARY KEY AUTOINCREMENT"));
  // A database made before desks were told apart gains the column; its rows keep a blank wallet.
  for (const table of ["desks", "desk_versions", "requests"]) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!cols.some((c) => c.name === "wallet")) db.exec(`ALTER TABLE ${table} ADD COLUMN wallet TEXT NOT NULL DEFAULT ''`);
  }
  // A batch payment keeps its lines; a single payment leaves the column empty.
  if (!(db.prepare("PRAGMA table_info(invoices)").all() as { name: string }[]).some((c) => c.name === "batch_lines")) {
    db.exec("ALTER TABLE invoices ADD COLUMN batch_lines TEXT");
  }
  // Likewise the currency of an invoice or request; rows from before have the desk's main one.
  for (const table of ["invoices", "requests"]) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!cols.some((c) => c.name === "unit")) db.exec(`ALTER TABLE ${table} ADD COLUMN unit TEXT NOT NULL DEFAULT ''`);
  }
  return {
    run: async (sql, params = []) => void db.prepare(sql).run(...(params as never[])),
    all: async (sql, params = []) => db.prepare(sql).all(...(params as never[])) as Row[],
    close: async () => db.close(),
  };
};

type PgLike = { query(sql: string, params?: unknown[]): Promise<{ rows: Row[] }>; exec?(sql: string): Promise<unknown>; end?(): Promise<void>; close?(): Promise<void> };
const numbered = (sql: string) => {
  let n = 0;
  return sql.replace(/\?/g, () => `$${++n}`);
};
const pgDb = (client: PgLike): Db => ({
  run: async (sql, params = []) => void (await client.query(numbered(sql), params)),
  all: async (sql, params = []) => (await client.query(numbered(sql), params)).rows,
  close: async () => void (await (client.end ?? client.close)?.call(client)),
});

export class Store {
  private constructor(private readonly db: Db) {}

  /** A SQLite database: a file path, or ":memory:" (the default) for tests. */
  static sqlite(path = ":memory:"): Store {
    return new Store(sqliteDb(path));
  }

  /** A fresh in-memory SQLite database. */
  static memory(): Store {
    return Store.sqlite(":memory:");
  }

  /** A hosted Postgres database, from a connection string (for example Neon's). Creates its tables if they are missing. */
  static async postgres(url: string): Promise<Store> {
    const { default: pg } = await import("pg");
    const pool = new pg.Pool({ connectionString: url, max: 5, idleTimeoutMillis: 30_000 });
    return Store.fromPg(pool as unknown as PgLike);
  }

  /** Any client with `query(sql, params)`; used with an in-process Postgres in tests. */
  static async fromPg(client: PgLike): Promise<Store> {
    const schema = SCHEMA.replaceAll("@@SERIAL@@", "BIGSERIAL PRIMARY KEY");
    if (client.exec) await client.exec(schema);
    else await client.query(schema);
    // Columns added after a hosted database was first made.
    for (const table of ["invoices", "requests"]) await client.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS unit TEXT NOT NULL DEFAULT ''`);
    await client.query("ALTER TABLE invoices ADD COLUMN IF NOT EXISTS batch_lines TEXT");
    return new Store(pgDb(client));
  }

  async close(): Promise<void> {
    await this.db.close();
  }

  async log(invoiceId: string | null, event: string, detail = ""): Promise<void> {
    await this.db.run("INSERT INTO audit_log (at, invoice_id, event, detail) VALUES (?, ?, ?, ?)", [new Date().toISOString(), invoiceId, event, detail]);
  }

  async auditLog(invoiceId: string): Promise<{ at: string; event: string; detail: string }[]> {
    return (await this.db.all("SELECT at, event, detail FROM audit_log WHERE invoice_id = ? ORDER BY id", [invoiceId])) as { at: string; event: string; detail: string }[];
  }

  // ---------------------------------------------------- payment requests
  // What a customer is asked to pay the desk. Whether it has been paid is read
  // from the chain, never from here.

  async insertRequest(r: PaymentRequest): Promise<void> {
    await this.db.run("INSERT INTO requests (id, wallet, customer, reference, amount, unit, due_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
      r.id, r.wallet, r.customer, r.reference, r.amount, r.unit ?? "", r.dueDate, r.createdAt,
    ]);
  }

  private requestOf(row: Row): PaymentRequest {
    return {
      id: String(row.id), wallet: String(row.wallet), customer: String(row.customer), reference: String(row.reference),
      amount: String(row.amount), unit: String(row.unit ?? ""), dueDate: String(row.due_date), createdAt: String(row.created_at),
    };
  }

  async getRequest(id: string): Promise<PaymentRequest | undefined> {
    const row = (await this.db.all("SELECT * FROM requests WHERE id = ?", [id]))[0];
    return row ? this.requestOf(row) : undefined;
  }

  async listRequests(wallet = ""): Promise<PaymentRequest[]> {
    return (await this.db.all("SELECT * FROM requests WHERE wallet = ? ORDER BY created_at DESC", [wallet])).map((r) => this.requestOf(r));
  }

  // ------------------------------------------------------------ labels
  // Display names for addresses and key hashes ("Acme Ltd", "Priya"). They only
  // make screens readable; nothing that moves money ever reads them.

  async setLabel(wallet: string, key: string, name: string, at: string): Promise<void> {
    await this.db.run(
      "INSERT INTO desk_labels (wallet, key, name, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(wallet, key) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at",
      [wallet, key, name, at],
    );
  }

  async deleteLabel(wallet: string, key: string): Promise<void> {
    await this.db.run("DELETE FROM desk_labels WHERE wallet = ? AND key = ?", [wallet, key]);
  }

  async labels(wallet = ""): Promise<Record<string, string>> {
    const rows = await this.db.all("SELECT key, name FROM desk_labels WHERE wallet = ?", [wallet]);
    return Object.fromEntries(rows.map((r) => [String(r.key), String(r.name)]));
  }

  // ------------------------------------------------------ desk versions
  // Every change the admin has made to the supplier list or limits, kept so a
  // screen can show it and a payment can find the reference outputs. The chain is
  // the authority: readers check each version against the wallet's script hashes
  // before using it.

  /**
   * One row per set of rule scripts. The same scripts can be saved again with the
   * addresses labelled differently (a former supplier becomes an approver), and
   * then the later labelling wins; the references of a saved row never change.
   */
  async insertDeskVersion(fingerprint: string, v: DeskVersionRow, wallet = ""): Promise<void> {
    const [old] = await this.db.all("SELECT payload FROM desk_versions WHERE fingerprint = ? AND wallet = ?", [fingerprint, wallet]);
    const refs = (x: DeskVersionRow) => JSON.stringify(Object.entries(x.refs ?? {}).sort().map(([k, r]) => [k, r.txHash, r.outputIndex]));
    if (old && refs(JSON.parse(old.payload as string) as DeskVersionRow) === refs(v)) {
      await this.db.run("DELETE FROM desk_versions WHERE fingerprint = ? AND wallet = ?", [fingerprint, wallet]);
    }
    await this.db.run("INSERT INTO desk_versions (wallet, fingerprint, payload, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (fingerprint) DO NOTHING", [
      wallet, fingerprint, JSON.stringify(v), v.createdAt,
    ]);
  }

  /** Newest first. */
  async listDeskVersions(limit = 50, wallet = ""): Promise<DeskVersionRow[]> {
    return (await this.db.all("SELECT payload FROM desk_versions WHERE wallet = ? ORDER BY id DESC LIMIT ?", [wallet, limit])).map(
      (r) => JSON.parse(r.payload as string) as DeskVersionRow,
    );
  }

  // ------------------------------------------------------------- desks

  async insertDesk(d: Desk): Promise<void> {
    await this.db.run("INSERT INTO desks (id, wallet, name, approvers, threshold, created_at) VALUES (?, ?, ?, ?, ?, ?)", [
      d.id, d.wallet, d.name, JSON.stringify(d.approvers), d.threshold, d.createdAt,
    ]);
  }

  async renameDesk(id: string, name: string): Promise<void> {
    await this.db.run("UPDATE desks SET name = ? WHERE id = ?", [name, id]);
  }

  /** The approvers of every app-side desk for a wallet, after they changed on chain. */
  async setDeskTeam(wallet: string, approvers: string[], threshold: number): Promise<void> {
    await this.db.run("UPDATE desks SET approvers = ?, threshold = ? WHERE wallet = ?", [JSON.stringify(approvers), threshold, wallet]);
  }

  async setDeploymentMembers(wallet: string, memberKeys: string[]): Promise<void> {
    await this.db.run("UPDATE deployments SET member_keys = ? WHERE wallet = ?", [JSON.stringify(memberKeys), wallet]);
  }

  async getDesk(id: string): Promise<Desk | undefined> {
    const r = (await this.db.all("SELECT * FROM desks WHERE id = ?", [id]))[0];
    return r && deskOf(r);
  }

  async listDesks(wallet = ""): Promise<Desk[]> {
    return (await this.db.all("SELECT * FROM desks WHERE wallet = ? ORDER BY created_at", [wallet])).map(deskOf);
  }

  // -------------------------------------------------- virtual accounts

  /** One key per desk; a new one replaces the old. Only its hash is kept. */
  async setAccountKey(wallet: string, keyHash: string, createdAt: string): Promise<void> {
    await this.db.run("INSERT INTO account_keys (wallet, key_hash, created_at) VALUES (?, ?, ?) ON CONFLICT (wallet) DO UPDATE SET key_hash = excluded.key_hash, created_at = excluded.created_at", [wallet, keyHash, createdAt]);
  }

  async walletOfAccountKey(keyHash: string): Promise<string | undefined> {
    const r = (await this.db.all("SELECT wallet FROM account_keys WHERE key_hash = ?", [keyHash]))[0];
    return r && String(r.wallet);
  }

  private accountOf(r: Row): Account {
    return { wallet: String(r.wallet), order: String(r.order_id), amount: String(r.amount), address: String(r.address), createdAt: String(r.created_at) };
  }

  async getAccount(wallet: string, order: string): Promise<Account | undefined> {
    const r = (await this.db.all("SELECT * FROM accounts WHERE wallet = ? AND order_id = ?", [wallet, order]))[0];
    return r && this.accountOf(r);
  }

  async setAccountAmount(wallet: string, order: string, amount: string): Promise<void> {
    await this.db.run("UPDATE accounts SET amount = ? WHERE wallet = ? AND order_id = ?", [amount, wallet, order]);
  }

  /** Accounts a payment page asked for, which carry no price. */
  async countUnpriced(wallet: string): Promise<number> {
    return Number((await this.db.all("SELECT COUNT(*) AS n FROM accounts WHERE wallet = ? AND amount = '0'", [wallet]))[0].n);
  }

  async insertAccount(a: Account): Promise<void> {
    await this.db.run("INSERT INTO accounts (wallet, order_id, amount, address, created_at) VALUES (?, ?, ?, ?, ?)", [a.wallet, a.order, a.amount, a.address, a.createdAt]);
  }

  /** Newest first. */
  async listAccounts(wallet: string, limit = 100): Promise<Account[]> {
    return (await this.db.all("SELECT * FROM accounts WHERE wallet = ? ORDER BY created_at DESC LIMIT ?", [wallet, limit])).map((r) => this.accountOf(r));
  }

  async walletsWithAccounts(limit = 200): Promise<string[]> {
    return (await this.db.all("SELECT DISTINCT wallet FROM accounts LIMIT ?", [limit])).map((r) => String(r.wallet));
  }

  async countAccounts(wallet: string): Promise<number> {
    return Number((await this.db.all("SELECT COUNT(*) AS n FROM accounts WHERE wallet = ?", [wallet]))[0].n);
  }

  // ---------------------------------------------------------- webhooks
  // The signing secret is kept as it is: it has to be used for every message.

  async setWebhook(w: Webhook): Promise<void> {
    await this.db.run("INSERT INTO webhooks (wallet, url, secret, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (wallet) DO UPDATE SET url = excluded.url, secret = excluded.secret, created_at = excluded.created_at", [w.wallet, w.url, w.secret, w.createdAt]);
  }

  private webhookOf(r: Row): Webhook {
    return { wallet: String(r.wallet), url: String(r.url), secret: String(r.secret), createdAt: String(r.created_at) };
  }

  async getWebhook(wallet: string): Promise<Webhook | undefined> {
    const r = (await this.db.all("SELECT * FROM webhooks WHERE wallet = ?", [wallet]))[0];
    return r && this.webhookOf(r);
  }

  async listWebhooks(limit = 200): Promise<Webhook[]> {
    return (await this.db.all("SELECT * FROM webhooks ORDER BY created_at LIMIT ?", [limit])).map((r) => this.webhookOf(r));
  }

  async removeWebhook(wallet: string): Promise<void> {
    await this.db.run("DELETE FROM webhooks WHERE wallet = ?", [wallet]);
    await this.db.run("DELETE FROM webhook_events WHERE wallet = ? AND delivered_at IS NULL", [wallet]);
  }

  /** Kept once: an event already noted is left as it is. */
  async addWebhookEvent(wallet: string, eventId: string, payload: string, now: number): Promise<void> {
    await this.db.run("INSERT INTO webhook_events (wallet, event_id, payload, next_at, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (wallet, event_id) DO NOTHING", [wallet, eventId, payload, now, now]);
  }

  private eventOf(r: Row): StoredEvent {
    return { wallet: String(r.wallet), eventId: String(r.event_id), payload: String(r.payload), attempts: Number(r.attempts), status: String(r.status), deliveredAt: r.delivered_at === null || r.delivered_at === undefined ? null : Number(r.delivered_at), createdAt: Number(r.created_at) };
  }

  async dueWebhookEvents(now: number, maxAttempts: number, limit = 20): Promise<StoredEvent[]> {
    return (await this.db.all("SELECT * FROM webhook_events WHERE delivered_at IS NULL AND attempts < ? AND next_at <= ? ORDER BY created_at LIMIT ?", [maxAttempts, now, limit])).map((r) => this.eventOf(r));
  }

  async noteWebhookAttempt(wallet: string, eventId: string, a: { attempts: number; status: string; deliveredAt: number | null; nextAt: number }): Promise<void> {
    await this.db.run("UPDATE webhook_events SET attempts = ?, status = ?, delivered_at = ?, next_at = ? WHERE wallet = ? AND event_id = ?", [a.attempts, a.status, a.deliveredAt, a.nextAt, wallet, eventId]);
  }

  /** Newest first. */
  async listWebhookEvents(wallet: string, limit = 10): Promise<StoredEvent[]> {
    return (await this.db.all("SELECT * FROM webhook_events WHERE wallet = ? ORDER BY created_at DESC LIMIT ?", [wallet, limit])).map((r) => this.eventOf(r));
  }

  // ---------------------------------------------------------- sessions

  /** Only a hash of the token is kept, so the table cannot be used to act as anyone. */
  async insertSession(tokenHash: string, keyHash: string, expiresAt: number, now: number): Promise<void> {
    await this.db.run("DELETE FROM sessions WHERE expires_at < ?", [now]);
    await this.db.run("INSERT INTO sessions (token_hash, key_hash, expires_at) VALUES (?, ?, ?)", [tokenHash, keyHash, expiresAt]);
  }

  /** The key hash signed in with this token, if the session has not run out. */
  async sessionKey(tokenHash: string, now: number): Promise<string | undefined> {
    const r = (await this.db.all("SELECT key_hash FROM sessions WHERE token_hash = ? AND expires_at >= ?", [tokenHash, now]))[0];
    return r && String(r.key_hash);
  }

  // --------------------------------------------------------- proposals

  async saveProposal(p: Proposal): Promise<void> {
    await this.db.run(
      "INSERT INTO proposals (id, wallet, payload, status, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, status = excluded.status",
      [p.id, p.wallet, JSON.stringify(p), p.status, p.createdAt],
    );
  }

  async getProposal(id: string): Promise<Proposal | undefined> {
    const r = (await this.db.all("SELECT payload FROM proposals WHERE id = ?", [id]))[0];
    return r ? (JSON.parse(String(r.payload)) as Proposal) : undefined;
  }

  /** Newest first. */
  async listProposals(wallet: string, limit = 20): Promise<Proposal[]> {
    return (await this.db.all("SELECT payload FROM proposals WHERE wallet = ? ORDER BY created_at DESC LIMIT ?", [wallet, limit])).map(
      (r) => JSON.parse(String(r.payload)) as Proposal,
    );
  }

  // ------------------------------------------------------- deployments
  // The record of a desk someone made from the app, so the people they invite can open it.
  // Public chain data only; the server checks it is consistent, never that it is genuine.

  async insertDeployment(d: PublishedDeployment): Promise<void> {
    await this.db.run("INSERT INTO deployments (wallet, record, admin_key, member_keys, created_at) VALUES (?, ?, ?, ?, ?)", [
      d.wallet, JSON.stringify(d.record), d.adminKey, JSON.stringify(d.memberKeys), d.createdAt,
    ]);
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

  async getDeployment(wallet: string): Promise<PublishedDeployment | undefined> {
    const r = (await this.db.all("SELECT * FROM deployments WHERE wallet = ?", [wallet]))[0];
    return r && this.deploymentOf(r);
  }

  /** Desks that name this key as administrator or approver, newest first. */
  async deploymentsFor(keyHash: string): Promise<PublishedDeployment[]> {
    return (await this.db.all("SELECT * FROM deployments ORDER BY created_at DESC"))
      .map((r) => this.deploymentOf(r))
      .filter((d) => d.adminKey === keyHash || d.memberKeys.includes(keyHash));
  }

  async countDeployments(): Promise<number> {
    return Number((await this.db.all("SELECT COUNT(*) AS n FROM deployments"))[0].n);
  }

  // ---------------------------------------------------------- invoices

  async insertInvoice(i: Invoice): Promise<void> {
    await this.db.run(
      `INSERT INTO invoices (id, desk_id, invoice_number, file_hash, supplier_address, amount,
         due_date, status, unsigned_tx, required_signers, valid_until, tx_hash, created_at, unit, batch_lines)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [i.id, i.deskId, i.invoiceNumber, i.fileHash, i.supplierAddress, i.amount, i.dueDate, i.status, i.unsignedTx, JSON.stringify(i.requiredSigners), i.validUntil, i.txHash, i.createdAt, i.unit ?? "", i.lines ? JSON.stringify(i.lines) : null],
    );
  }

  /** Forget a payment that was never sent, with the signatures collected for it. */
  async deleteInvoice(id: string): Promise<void> {
    await this.db.run("DELETE FROM approvals WHERE invoice_id = ?", [id]);
    await this.db.run("DELETE FROM invoices WHERE id = ?", [id]);
  }

  async getInvoice(id: string): Promise<Invoice | undefined> {
    const r = (await this.db.all("SELECT * FROM invoices WHERE id = ?", [id]))[0];
    return r && invoiceOf(r);
  }

  async listInvoices(deskId?: string): Promise<Invoice[]> {
    const rows = deskId
      ? await this.db.all("SELECT * FROM invoices WHERE desk_id = ? ORDER BY created_at DESC", [deskId])
      : await this.db.all("SELECT * FROM invoices ORDER BY created_at DESC");
    return rows.map(invoiceOf);
  }

  async attachTx(id: string, unsignedTx: string, requiredSigners: string[], validUntil: number): Promise<void> {
    await this.db.run("UPDATE invoices SET unsigned_tx = ?, required_signers = ?, valid_until = ?, status = 'awaiting_approval' WHERE id = ?", [
      unsignedTx, JSON.stringify(requiredSigners), validUntil, id,
    ]);
  }

  async setStatus(id: string, status: InvoiceStatus, txHash?: string): Promise<void> {
    await this.db.run("UPDATE invoices SET status = ?, tx_hash = COALESCE(?, tx_hash) WHERE id = ?", [status, txHash ?? null, id]);
  }

  /** Forget the attached transaction and its signatures (it expired or is being rebuilt). */
  async resetTx(id: string): Promise<void> {
    await this.db.run("DELETE FROM approvals WHERE invoice_id = ?", [id]);
    await this.db.run("UPDATE invoices SET unsigned_tx = NULL, required_signers = '[]', valid_until = NULL, status = 'registered' WHERE id = ?", [id]);
  }

  // --------------------------------------------------------- approvals

  async insertApproval(a: Approval): Promise<void> {
    await this.db.run("INSERT INTO approvals (invoice_id, key_hash, witness, created_at) VALUES (?, ?, ?, ?)", [a.invoiceId, a.keyHash, a.witness, a.createdAt]);
  }

  async approvals(invoiceId: string): Promise<Approval[]> {
    return (await this.db.all("SELECT * FROM approvals WHERE invoice_id = ? ORDER BY created_at", [invoiceId])).map((r) => ({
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
    unit: String(r.unit ?? ""),
    lines: r.batch_lines ? (JSON.parse(String(r.batch_lines)) as BatchLine[]) : null,
    dueDate: String(r.due_date),
    status: String(r.status) as InvoiceStatus,
    unsignedTx: (r.unsigned_tx as string | null) ?? null,
    requiredSigners: JSON.parse(String(r.required_signers)) as string[],
    validUntil: r.valid_until === null || r.valid_until === undefined ? null : Number(r.valid_until),
    txHash: (r.tx_hash as string | null) ?? null,
    createdAt: String(r.created_at),
  };
}
