import { deserializeAddress } from "@meshsdk/core";
import { randomUUID, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { adminKeyHashes, sharedAdminProblems } from "../adminPolicy.js";
import { type BatchLine, MAX_BATCH_LINES, totalOf } from "../batch.js";
import { loadDeployment, type DeploymentRecord } from "../deploy/record.js";
import { challenges, type MessageVerifier, newToken, SESSION_MS, tokenHash, verifyMessage } from "./auth.js";
import type { Desk, Invoice, Proposal, Store } from "./db.js";
import { validOrderId, virtualAccountAddress } from "../virtualAccount.js";
import { deliver, webhookUrlProblem } from "./webhooks.js";
import { chainTarget, ProxyRefused } from "./chainProxy.js";
import type { Signatures } from "./signatures.js";

// HTTP API of the signature backend. It is convenience, not authority: it
// stores invoices and witness sets and merges them, and it never holds a key.
// Every rule that moves money is enforced on-chain; if this service vanished,
// approvers could still co-sign and submit by hand.

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export type AppDeps = {
  store: Store;
  signatures: Signatures;
  /** Koios base URL the chain pass-through forwards to; defaults to public preprod. */
  chainUpstream?: string;
  /** Koios token, added to forwarded requests so it never reaches a browser. */
  chainToken?: string;
  /** Clock in POSIX ms; injectable for tests. */
  now?: () => number;
  /** Reads a desk's approvers from the chain. */
  teamOf?: (record: DeploymentRecord) => Promise<{ members: string[]; threshold: number }>;
  /** The record of the desk that ships with the app, which nobody publishes. */
  demoRecord?: DeploymentRecord;
  /** Let webhooks point at this machine; for tests and local development only. */
  allowLocalWebhooks?: boolean;
  /** The wallet that collects virtual accounts by itself, when there is one. */
  relayerAddress?: string | null;
  /** Send mock test money to an address, when this server has some to give. */
  faucet?: (address: string) => Promise<string>;
  /**
   * Require a wallet sign-in for every change, and membership of the desk
   * changed. The server entry point always sets it; leaving it out is for tests
   * of the routes themselves.
   */
  signIn?: boolean;
  /** Injectable for tests. */
  verify?: MessageVerifier;
};

const HEX64 = /^[0-9a-f]{64}$/;
const HEX = /^[0-9a-f]+$/;
const KEY_HASH = /^[0-9a-f]{56}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BODY = 256 * 1024;
const WALLET = /^addr(_test)?1[0-9a-z]{20,200}$/;
/** Most desks the public backend will publish, so it cannot be filled without limit. */
const MAX_DEPLOYMENTS = 2000;
/** Most administrator transactions one desk may have waiting at once. */
const MAX_OPEN_PROPOSALS = 10;

type Json = Record<string, unknown>;

/** The lines of a batch payment, or null for a single one. */
function batchLines(raw: unknown, total: string): BatchLine[] | null {
  if (raw === undefined || raw === null) return null;
  const bad = (why: string) => new HttpError(400, why);
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_BATCH_LINES) throw bad(`lines must list 1 to ${MAX_BATCH_LINES} payments`);
  const lines = (raw as Partial<BatchLine>[]).map((l) => {
    if (typeof l?.supplierAddress !== "string" || !l.supplierAddress.startsWith("addr") || l.supplierAddress.length > 200) throw bad("every line needs a bech32 supplierAddress");
    if (typeof l.amount !== "string" || !/^[1-9]\d{0,29}$/.test(l.amount)) throw bad("every line needs a positive integer amount of token units");
    if (typeof l.reference !== "string" || l.reference.length > 60) throw bad("every line needs a reference of at most 60 characters (it may be empty)");
    return { supplierAddress: l.supplierAddress, amount: l.amount, reference: l.reference };
  });
  if (totalOf(lines) !== BigInt(total)) throw bad("amount must be the total of the lines");
  return lines;
}

/** The currency an invoice or request is in: blank for the desk's main one, else a policy id and asset name in hex. */
function unitOf(body: Record<string, unknown>): string {
  const u = body.unit;
  if (u === undefined || u === "") return "";
  if (typeof u !== "string" || !/^[0-9a-f]{56}([0-9a-f]{2}){0,32}$/.test(u)) throw new HttpError(400, "unit must be a policy id followed by the asset name, in hex");
  return u;
}

function str(body: Json, key: string, max = 256): string {
  const v = body[key];
  if (typeof v !== "string" || v.length === 0 || v.length > max) {
    throw new HttpError(400, `${key} must be a non-empty string of at most ${max} characters`);
  }
  return v;
}

function keyHashList(body: Json, key: string): string[] {
  const v = body[key];
  if (!Array.isArray(v) || v.length === 0 || !v.every((k) => typeof k === "string" && KEY_HASH.test(k))) {
    throw new HttpError(400, `${key} must be a non-empty list of 56-character hex key hashes`);
  }
  if (new Set(v).size !== v.length) throw new HttpError(400, `${key} must not repeat a key`);
  return v as string[];
}

function progress(invoice: Invoice, desk: Desk, signed: string[]) {
  const approversSigned = signed.filter((k) => desk.approvers.includes(k));
  return {
    required: invoice.requiredSigners,
    signed: approversSigned,
    missing: invoice.requiredSigners.filter((k) => !approversSigned.includes(k)),
    threshold: desk.threshold,
  };
}

/** A bound on what one desk can make this server store. */
const MAX_ACCOUNTS = 5000;
/** Addresses anyone may ask for from a checkout page, so they cannot crowd out a shop's own. */
const MAX_UNPRICED = 300;
/** Test money: one gift per address per 10 minutes, and this many an hour in all. */
const FAUCET_WAIT_MS = 10 * 60_000;
const FAUCET_PER_HOUR = 30;

/** A person's wallet on a test network: not a script, not mainnet. */
function isTestKeyAddress(address: string): boolean {
  if (!address.startsWith("addr_test1")) return false;
  try {
    return deserializeAddress(address).pubKeyHash !== "";
  } catch {
    return false;
  }
}

export function createApp(deps: AppDeps) {
  const gifts: { address: string; at: number }[] = [];
  const { store, signatures } = deps;
  const now = deps.now ?? (() => Date.now());

  async function deskOrFail(id: string): Promise<Desk> {
    const d = await store.getDesk(id);
    if (!d) throw new HttpError(404, "desk not found");
    return d;
  }
  async function invoiceOrFail(id: string): Promise<Invoice> {
    const i = await store.getInvoice(id);
    if (!i) throw new HttpError(404, "invoice not found");
    return i;
  }

  async function view(invoice: Invoice) {
    const desk = await deskOrFail(invoice.deskId);
    const approvals = await store.approvals(invoice.id);
    return {
      ...invoice,
      progress: progress(invoice, desk, approvals.map((a) => a.keyHash)),
      approvals: approvals.map((a) => ({ keyHash: a.keyHash, at: a.createdAt })),
      log: await store.auditLog(invoice.id),
    };
  }

  /** Which desk a request is about: its wallet address, from the query or the body. Blank means the original, unnamed desk. */
  function walletOf(query: URLSearchParams, body: Json): string {
    const w = query.get("wallet") ?? (typeof body.wallet === "string" ? body.wallet : "");
    if (w !== "" && !WALLET.test(w)) throw new HttpError(400, "wallet must be a bech32 address");
    return w;
  }

  /** A record a person published: well formed, and describing one consistent desk. */
  function checkRecord(raw: unknown): DeploymentRecord {
    const r = raw as DeploymentRecord;
    const fail = () => new HttpError(400, "that is not a consistent desk record");
    if (!r || typeof r !== "object" || (r.network !== "preprod" && r.network !== "devnet")) throw fail();
    if (typeof r.wallet?.address !== "string" || !WALLET.test(r.wallet.address)) throw fail();
    if (typeof r.roles?.admin?.keyHash !== "string" || !KEY_HASH.test(r.roles.admin.keyHash)) throw fail();
    if (!Array.isArray(r.roles.approvers) || r.roles.approvers.length < 1 || r.roles.approvers.length > 12) throw fail();
    if (!r.roles.approvers.every((a) => typeof a?.keyHash === "string" && KEY_HASH.test(a.keyHash))) throw fail();
    const shared = r.roles.admin.shared;
    if (shared && (typeof shared !== "object" || !Array.isArray(shared.keyHashes) || sharedAdminProblems(shared).length > 0 || shared.creator !== r.roles.admin.keyHash)) throw fail();
    try {
      loadDeployment(r);
    } catch {
      throw fail();
    }
    return r;
  }

  const pending = challenges(now);

  /**
   * The keys that may change a desk's records: its administrators and its
   * approvers. Null when no record is known for the wallet, so there is nobody
   * to compare with.
   */
  async function recordOf(wallet: string): Promise<DeploymentRecord | undefined> {
    const published = wallet ? await store.getDeployment(wallet) : undefined;
    const demo = !wallet || deps.demoRecord?.wallet?.address === wallet ? deps.demoRecord : undefined;
    return (published?.record as DeploymentRecord | undefined) ?? demo;
  }

  async function peopleOf(wallet: string): Promise<string[] | null> {
    const record = await recordOf(wallet);
    if (!record) return null;
    // The team can change after the record was written; the desk rows follow the chain.
    const desks = wallet ? await store.listDesks(wallet) : [];
    const approvers = desks.length > 0 ? desks.flatMap((d) => d.approvers) : record.roles.approvers.map((a) => a.keyHash);
    return [...adminKeyHashes(record.roles.admin), ...approvers];
  }

  /**
   * Every change needs a sign-in, decided here in one place so that a new route
   * is closed until it is listed. A signature on a transaction is its own proof,
   * and re-reading the team takes nothing from the caller, so those stay open.
   */
  async function authorize(seg: string[], query: URLSearchParams, body: Json, token: string): Promise<void> {
    if (seg[1] === "session") return;
    // Test money is for people who have not joined anything yet; its route limits it.
    if (seg[1] === "faucet") return;
    if (seg[1] === "desks" && seg[2] === "team") return;
    if ((seg[1] === "invoices" || seg[1] === "proposals") && seg[3] === "approvals") return;
    // A buyer has no sign-in. These only make an order's address, which money can leave for the desk alone.
    if (seg[1] === "requests" && seg.length === 4 && seg[3] === "account") return;
    if (seg[1] === "accounts" && seg.length === 3 && seg[2] === "checkout") return;
    // Creating an account carries a shop's secret key, which its route checks.
    if (seg[1] === "accounts" && seg.length === 2) return;
    // A shop's server manages its webhook with the desk's secret key.
    if (seg[1] === "webhooks" && token && (await store.walletOfAccountKey(tokenHash(token)))) return;
    const me = token ? await store.sessionKey(tokenHash(token), now()) : undefined;
    if (!me) throw new HttpError(401, "Sign in with your wallet to make changes.");
    const refuse = () => new HttpError(403, "Only this desk's administrators and approvers can change its records.");

    if (seg[1] === "deployments") {
      // Publishing: the signer must be one of the people the record names.
      const record = checkRecord(body.record);
      if (![...adminKeyHashes(record.roles.admin), ...record.roles.approvers.map((a) => a.keyHash)].includes(me)) throw refuse();
      return;
    }
    if (seg[1] === "accounts" || seg[1] === "webhooks") {
      // A new secret key lets its holder add to the desk's list: administrators only.
      const record = await recordOf(walletOf(query, body));
      if (!record || !adminKeyHashes(record.roles.admin).includes(me)) throw new HttpError(403, "Only this desk's administrators can do this.");
      return;
    }
    let wallet: string | undefined;
    if (seg[1] === "invoices") {
      const deskId = seg[2] ? (await store.getInvoice(seg[2]))?.deskId : typeof body.deskId === "string" ? body.deskId : undefined;
      wallet = deskId ? (await store.getDesk(deskId))?.wallet : undefined;
    } else if (seg[1] === "desks" && seg[2]) {
      wallet = (await store.getDesk(seg[2]))?.wallet;
    } else if (seg[1] === "proposals" && seg[2]) {
      wallet = (await store.getProposal(seg[2]))?.wallet;
    } else {
      wallet = walletOf(query, body);
    }
    // Something that does not exist is left for its route to refuse.
    if (wallet === undefined) return;
    const people = await peopleOf(wallet);
    if (people && !people.includes(me)) throw refuse();
  }

  async function route(method: string, path: string, query: URLSearchParams, body: Json, token = ""): Promise<{ status: number; body: unknown }> {
    const ok = (b: unknown, status = 200) => ({ status, body: b });
    const seg = path.split("/").filter(Boolean); // ["api", "invoices", id, ...]
    if (seg[0] !== "api") throw new HttpError(404, "not found");
    if (deps.signIn && method !== "GET") await authorize(seg, query, body, token);

    // ------------------------------------------------------- sign-in
    if (seg[1] === "session" && method === "POST") {
      if (seg.length === 3 && seg[2] === "challenge") return ok(pending.issue());
      if (seg.length === 2) {
        const message = str(body, "message", 300);
        const signature = str(body, "signature", 4000).toLowerCase();
        const key = str(body, "key", 1000).toLowerCase();
        if (!HEX.test(signature) || !HEX.test(key)) throw new HttpError(400, "signature and key must be hex");
        if (!pending.take(message)) throw new HttpError(401, "That sign-in message is not one this server is waiting for. Try again.");
        const keyHash = await (deps.verify ?? verifyMessage)(message, { signature, key });
        if (!keyHash) throw new HttpError(401, "The wallet's signature could not be confirmed.");
        const newSession = newToken();
        const expiresAt = now() + SESSION_MS;
        await store.insertSession(tokenHash(newSession), keyHash, expiresAt, now());
        return ok({ token: newSession, keyHash, expiresAt }, 201);
      }
    }

    // -------------------------------------------------------- desks
    if (seg[1] === "desks") {
      // Re-read who approves from the chain, after a team change. The request says
      // which desk; the answer comes from the chain alone.
      if (method === "POST" && seg.length === 3 && seg[2] === "team") {
        const wallet = walletOf(query, body);
        const published = wallet ? await store.getDeployment(wallet) : undefined;
        const demo = !wallet || deps.demoRecord?.wallet?.address === wallet ? deps.demoRecord : undefined;
        const record = (published?.record as DeploymentRecord | undefined) ?? demo;
        if (!record || !deps.teamOf) throw new HttpError(404, "no desk record is known for that wallet");
        let team: { members: string[]; threshold: number };
        try {
          team = await deps.teamOf(record);
        } catch (e) {
          throw new HttpError(502, e instanceof Error ? e.message : "the chain could not be read");
        }
        await store.setDeskTeam(wallet, team.members, team.threshold);
        if (published) await store.setDeploymentMembers(wallet, [...new Set([...team.members, ...adminKeyHashes(record.roles.admin)])]);
        await store.log(null, "team_read", `${team.threshold} of ${team.members.length}`);
        return ok(team);
      }
      if (method === "POST" && seg.length === 2) {
        const approvers = keyHashList(body, "approvers");
        const threshold = body.threshold;
        if (!Number.isInteger(threshold) || (threshold as number) < 1 || (threshold as number) > approvers.length) {
          throw new HttpError(400, "threshold must be an integer between 1 and the number of approvers");
        }
        const desk: Desk = {
          id: randomUUID(),
          wallet: walletOf(query, body),
          name: str(body, "name", 80),
          approvers,
          threshold: threshold as number,
          createdAt: new Date(now()).toISOString(),
        };
        await store.insertDesk(desk);
        await store.log(null, "desk_created", desk.id);
        return ok(desk, 201);
      }
      if (method === "GET" && seg.length === 2) return ok(await store.listDesks(walletOf(query, body)));
      if (method === "GET" && seg.length === 3) return ok(await deskOrFail(seg[2]));
      // A display name only; nothing that moves money reads it.
      if (method === "PUT" && seg.length === 3) {
        const desk = await deskOrFail(seg[2]);
        const name = str(body, "name", 80);
        await store.renameDesk(desk.id, name);
        await store.log(null, "desk_renamed", desk.id);
        return ok({ ...desk, name });
      }
    }

    // ------------------------------------------------------- labels
    if (seg[1] === "labels" && seg.length === 2) {
      if (method === "GET") return ok(await store.labels(walletOf(query, body)));
      if (method === "PUT") {
        const key = str(body, "key", 130);
        if (!/^(addr(_test)?1[0-9a-z]{20,}|[0-9a-f]{56})$/.test(key)) throw new HttpError(400, "key must be an address or a 56-character key hash");
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (name.length > 60) throw new HttpError(400, "name must be at most 60 characters");
        const wallet = walletOf(query, body);
        if (name === "") await store.deleteLabel(wallet, key);
        else await store.setLabel(wallet, key, name, new Date(now()).toISOString());
        return ok({ key, name });
      }
    }

    /** The order's account, made if there is none. `amount` "0" means no price is known. */
    async function ensureAccount(wallet: string, record: DeploymentRecord, order: string, amount: string) {
      const existing = await store.getAccount(wallet, order);
      if (existing) {
        // A price from the desk or its own stored request replaces "not known".
        if (existing.amount === "0" && amount !== "0") {
          await store.setAccountAmount(wallet, order, amount);
          return { account: { ...existing, amount }, made: false };
        }
        return { account: existing, made: false };
      }
      const full = amount === "0" ? (await store.countUnpriced(wallet)) >= MAX_UNPRICED : (await store.countAccounts(wallet)) >= MAX_ACCOUNTS;
      if (full) throw new HttpError(503, "this desk has too many accounts on this server");
      const address = virtualAccountAddress(loadDeployment(record).desk.config, order, record.networkId);
      const account = { wallet, order, amount, address, createdAt: new Date(now()).toISOString() };
      await store.insertAccount(account);
      return { account, made: true };
    }

    // ------------------------------------------------ payment requests
    if (seg[1] === "requests") {
      if (seg.length === 2 && method === "GET") return ok(await store.listRequests(walletOf(query, body)));
      if (seg.length === 2 && method === "POST") {
        const customer = str(body, "customer", 80);
        const reference = str(body, "reference", 60);
        const amount = str(body, "amount", 20);
        if (!/^[1-9][0-9]{0,17}$/.test(amount)) throw new HttpError(400, "amount must be a positive whole number of the token's smallest unit");
        const dueDate = str(body, "dueDate", 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new HttpError(400, "dueDate must be YYYY-MM-DD");
        const r = { id: randomUUID(), wallet: walletOf(query, body), customer, reference, amount, unit: unitOf(body), dueDate, createdAt: new Date(now()).toISOString() };
        await store.insertRequest(r);
        return ok(r, 201);
      }
      // The buyer asks for an address to send to. Order and price come from the stored request.
      if (seg.length === 4 && seg[3] === "account" && method === "POST") {
        const r = await store.getRequest(seg[2]);
        const record = r && (await recordOf(r.wallet));
        if (!r || !record) throw new HttpError(404, "no such payment request");
        if (r.unit && r.unit !== record.asset.unit) throw new HttpError(400, "sending to an address works for the desk's main currency only");
        return ok((await ensureAccount(r.wallet, record, r.id, r.amount)).account);
      }
      if (seg.length === 3 && method === "GET") {
        const r = await store.getRequest(seg[2]);
        if (!r) throw new HttpError(404, "no such payment request");
        return ok(r);
      }
    }

    // ----------------------------------------------- virtual accounts
    if (seg[1] === "faucet" && seg.length === 2 && method === "POST") {
      if (!deps.faucet) throw new HttpError(503, "this server has no test money to give");
      const address = str(body, "address", 130);
      if (!isTestKeyAddress(address)) throw new HttpError(400, "send a wallet address on the Cardano test network");
      const at = now();
      while (gifts.length > 0 && gifts[0].at <= at - 60 * 60_000) gifts.shift();
      if (gifts.some((g) => g.address === address && g.at > at - FAUCET_WAIT_MS)) throw new HttpError(429, "test money was just sent to this wallet; wait 10 minutes");
      if (gifts.length >= FAUCET_PER_HOUR) throw new HttpError(429, "a lot of test money has been asked for; try again later");
      const gift = { address, at };
      gifts.push(gift);
      try {
        return ok({ tx: await deps.faucet(address) }, 201);
      } catch (e) {
        console.error("faucet:", e instanceof Error ? e.message : e);
        gifts.splice(gifts.indexOf(gift), 1);
        throw new HttpError(503, "the test money could not be sent just now; try again in a minute");
      }
    }
    if (seg[1] === "accounts") {
      if (seg.length === 3 && seg[2] === "key" && method === "POST") {
        const wallet = walletOf(query, body);
        if (!wallet || !(await recordOf(wallet))) throw new HttpError(404, "no desk is published for that wallet");
        const key = randomBytes(32).toString("hex");
        await store.setAccountKey(wallet, tokenHash(key), new Date(now()).toISOString());
        return ok({ key }, 201);
      }
      if (seg.length === 3 && seg[2] === "relayer" && method === "GET") return ok({ address: deps.relayerAddress ?? null });
      if (seg.length === 2 && method === "GET") return ok(await store.listAccounts(walletOf(query, body)));
      // A checkout link can be edited by anyone, so no price is taken from it.
      if (seg.length === 3 && seg[2] === "checkout" && method === "POST") {
        const wallet = walletOf(query, body);
        const record = wallet ? await recordOf(wallet) : undefined;
        if (!wallet || !record) throw new HttpError(404, "no desk is published for that wallet");
        const order = str(body, "order", 60);
        if (!validOrderId(order)) throw new HttpError(400, "order must be letters, numbers, dots, dashes or underscores");
        return ok({ address: (await ensureAccount(wallet, record, order, "0")).account.address });
      }
      if (seg.length === 2 && method === "POST") {
        let wallet = token ? await store.walletOfAccountKey(tokenHash(token)) : undefined;
        if (!wallet && token) {
          // The app, signed in as one of the desk's own people.
          const me = await store.sessionKey(tokenHash(token), now());
          const named = walletOf(query, body);
          if (me && named && (await peopleOf(named))?.includes(me)) wallet = named;
        }
        const record = wallet ? await recordOf(wallet) : undefined;
        if (!wallet || !record) throw new HttpError(401, "A desk's secret key is needed: Authorization: Bearer <key>.");
        const order = str(body, "order", 60);
        if (!validOrderId(order)) throw new HttpError(400, "order must be letters, numbers, dots, dashes or underscores");
        const amount = str(body, "amount", 20);
        if (!/^[1-9][0-9]{0,17}$/.test(amount)) throw new HttpError(400, "amount must be a positive whole number of the token's smallest unit");
        const existing = await store.getAccount(wallet, order);
        if (existing && existing.amount !== "0" && existing.amount !== amount) throw new HttpError(409, "that order already has an account for a different amount");
        const { account, made } = await ensureAccount(wallet, record, order, amount);
        return ok(account, made ? 201 : 200);
      }
    }

    // ------------------------------------------------------- webhooks
    if (seg[1] === "webhooks") {
      // What was sent, for the app. The full address and the secret are not given out again.
      if (method === "GET" && seg.length === 2) {
        const wallet = walletOf(query, body);
        const hook = await store.getWebhook(wallet);
        const events = (await store.listWebhookEvents(wallet)).map((e) => {
          const p = JSON.parse(e.payload) as { type: string; order: string | null };
          return { type: p.type, order: p.order, delivered: e.deliveredAt !== null, attempts: e.attempts, status: e.status, at: new Date(e.createdAt).toISOString() };
        });
        return ok({ host: hook ? new URL(hook.url).host : null, events: hook ? events : [] });
      }
      const wallet = (token ? await store.walletOfAccountKey(tokenHash(token)) : undefined) ?? walletOf(query, body);
      if (!wallet || !(await recordOf(wallet))) throw new HttpError(404, "no desk is published for that wallet");
      if (seg.length === 2 && method === "PUT") {
        const url = str(body, "url", 500);
        const problem = webhookUrlProblem(url, deps.allowLocalWebhooks);
        if (problem) throw new HttpError(400, problem);
        const secret = randomBytes(32).toString("hex");
        await store.setWebhook({ wallet, url, secret, createdAt: new Date(now()).toISOString() });
        return ok({ url, secret }, 201);
      }
      if (seg.length === 2 && method === "DELETE") {
        await store.removeWebhook(wallet);
        return ok({ removed: true });
      }
      if (seg.length === 3 && seg[2] === "test" && method === "POST") {
        if (!(await store.getWebhook(wallet))) throw new HttpError(404, "no webhook address is set");
        const at = now();
        const id = `ping:${at}`;
        await store.addWebhookEvent(wallet, id, JSON.stringify({ id, type: "ping", desk: wallet, order: null, amount: "0", unit: "", tx: null, at: new Date(at).toISOString(), expected: null, settled: null }), at);
        await deliver({ store, recordOf, now, allowLocal: deps.allowLocalWebhooks, chain: { deposits: async () => [], waiting: async () => [] } });
        return ok({ queued: true });
      }
    }

    // -------------------------------------------------- desk versions
    if (seg[1] === "versions" && seg.length === 2) {
      if (method === "GET") return ok(await store.listDeskVersions(50, walletOf(query, body)));
      if (method === "POST") {
        const list = body.suppliers;
        if (
          !Array.isArray(list) ||
          list.length > 200 ||
          !list.every((a) => typeof a === "string" && a.startsWith("addr") && a.length <= 120)
        ) {
          throw new HttpError(400, "suppliers must be a list of up to 200 bech32 addresses (an empty list means the desk is paused)");
        }
        const lim = body.limits as Record<string, unknown> | undefined;
        const limits = { tokenMax: lim?.tokenMax, adaMax: lim?.adaMax, maxFee: lim?.maxFee };
        if (!Object.values(limits).every((v) => Number.isSafeInteger(v) && (v as number) > 0)) {
          throw new HttpError(400, "limits must be positive whole numbers: tokenMax, adaMax, maxFee");
        }
        const prev = body.tokenPrevious;
        if (prev !== undefined && (typeof prev !== "string" || !KEY_HASH.test(prev.toLowerCase()))) {
          throw new HttpError(400, "tokenPrevious must be a 56-character script hash");
        }
        // A two-currency desk has a second cap and fee rule, and a limit for that cap.
        const second = lim?.tokenMax2 !== undefined;
        if (second && !(Number.isSafeInteger(lim.tokenMax2) && (lim.tokenMax2 as number) > 0)) throw new HttpError(400, "limits.tokenMax2 must be a positive whole number");
        const prev2 = body.tokenPrevious2;
        if (prev2 !== undefined && (typeof prev2 !== "string" || !KEY_HASH.test(prev2.toLowerCase()))) {
          throw new HttpError(400, "tokenPrevious2 must be a 56-character script hash");
        }
        const RULES = ["recipients", "assets", "tokenCap", "adaCap", "feeCap", "treasuryFee", ...(second ? ["tokenCap2", "treasuryFee2"] : [])];
        const hashesIn = (body.hashes ?? {}) as Record<string, unknown>;
        const refsIn = (body.refs ?? {}) as Record<string, { txHash?: unknown; outputIndex?: unknown } | undefined>;
        const hashes: Record<string, string> = {};
        const refs: Record<string, { txHash: string; outputIndex: number }> = {};
        for (const k of RULES) {
          const h = hashesIn[k];
          if (typeof h !== "string" || !KEY_HASH.test(h.toLowerCase())) throw new HttpError(400, `hashes.${k} must be a 56-character script hash`);
          hashes[k] = h.toLowerCase();
          const r = refsIn[k];
          if (!r || typeof r.txHash !== "string" || !HEX64.test(r.txHash) || !Number.isInteger(r.outputIndex) || (r.outputIndex as number) < 0) {
            throw new HttpError(400, `refs.${k} must be { txHash: 64 hex characters, outputIndex: a non-negative integer }`);
          }
          refs[k] = { txHash: r.txHash, outputIndex: r.outputIndex as number };
        }
        const payers = body.payers;
        if (payers !== undefined && (!Array.isArray(payers) || payers.length > 20 || !payers.every((a) => typeof a === "string" && a.startsWith("addr") && a.length <= 120))) {
          throw new HttpError(400, "payers must be a list of up to 20 bech32 addresses");
        }
        const row = {
          suppliers: [...new Set(list as string[])],
          ...(payers ? { payers: [...new Set(payers as string[])] } : {}),
          limits: { ...(limits as { tokenMax: number; adaMax: number; maxFee: number }), ...(second ? { tokenMax2: lim.tokenMax2 as number } : {}) },
          ...(prev2 ? { tokenPrevious2: (prev2 as string).toLowerCase() } : {}),
          ...(prev ? { tokenPrevious: (prev as string).toLowerCase() } : {}),
          hashes,
          refs,
          createdAt: new Date(now()).toISOString(),
        };
        await store.insertDeskVersion(RULES.map((k) => hashes[k]).join(""), row, walletOf(query, body));
        await store.log(null, "desk_version", hashes.recipients);
        return ok(row, 201);
      }
    }

    // --------------------------------------------- administrator proposals
    if (seg[1] === "proposals") {
      /** The published desk a proposal is about, which must have a shared administrator. */
      const sharedOf = async (wallet: string) => {
        const d = await store.getDeployment(wallet);
        const shared = (d?.record as DeploymentRecord | undefined)?.roles.admin.shared;
        if (!shared) throw new HttpError(404, "no desk with a shared administrator is published for that wallet");
        return shared;
      };
      const view = (p: Proposal) => ({ ...p, witnesses: undefined, signed: Object.keys(p.witnesses) });

      if (seg.length === 2 && method === "GET") return ok((await store.listProposals(walletOf(query, body))).map(view));
      if (seg.length === 2 && method === "POST") {
        const wallet = walletOf(query, body);
        const admin = await sharedOf(wallet);
        const kind = body.kind;
        if (kind !== "rules" && kind !== "recover" && kind !== "close" && kind !== "team" && kind !== "team-apply") {
          throw new HttpError(400, "kind must be rules, team, team-apply, close or recover");
        }
        const change = body.change ?? null;
        const described = kind === "rules" || kind === "team";
        if (described && (typeof change !== "object" || change === null || Array.isArray(change))) throw new HttpError(400, "change must describe the rules change");
        const unsignedTx = str(body, "unsignedTx", 64 * 1024).toLowerCase();
        if (!HEX.test(unsignedTx)) throw new HttpError(400, "unsignedTx must be hex");
        const signers = keyHashList(body, "signers");
        if (signers.some((k) => !admin.keyHashes.includes(k))) throw new HttpError(400, "signers must all be administrators of this desk");
        if (signers.length < admin.threshold) throw new HttpError(400, `at least ${admin.threshold} administrators must sign`);
        const createdBy = str(body, "createdBy", 56);
        if (!signers.includes(createdBy)) throw new HttpError(400, "createdBy must be one of the signers");
        let existing: string[];
        try {
          existing = (await signatures.merge(unsignedTx, [])).signers;
        } catch {
          throw new HttpError(400, "unsignedTx is not a valid transaction");
        }
        if (existing.length > 0) throw new HttpError(400, "the proposed transaction must carry no signatures yet");
        const open = (await store.listProposals(wallet, 100)).filter((p) => p.status === "open");
        if (open.length >= MAX_OPEN_PROPOSALS) throw new HttpError(429, "too many changes are waiting already; cancel one first");
        const p: Proposal = {
          id: randomUUID(),
          wallet,
          kind,
          change: described ? (change as Record<string, unknown>) : null,
          unsignedTx,
          signers,
          witnesses: {},
          createdBy,
          createdAt: new Date(now()).toISOString(),
          status: "open",
          txHash: null,
        };
        await store.saveProposal(p);
        await store.log(null, "change_proposed", `${kind} ${p.id}`);
        return ok(view(p), 201);
      }

      const p = seg[2] ? await store.getProposal(seg[2]) : undefined;
      if (!p) throw new HttpError(404, "no such proposal");
      if (seg.length === 3 && method === "GET") return ok(view(p));
      if (seg[3] === "approvals" && method === "POST") {
        if (p.status !== "open") throw new HttpError(409, `this change is ${p.status}`);
        const witness = str(body, "witness", 64 * 1024).toLowerCase();
        if (!HEX.test(witness)) throw new HttpError(400, "witness must be hex");
        let signed: string[];
        try {
          signed = (await signatures.merge(p.unsignedTx, [witness])).signers;
        } catch {
          throw new HttpError(400, "the witness does not verify against this transaction");
        }
        const added = signed.filter((k) => !p.witnesses[k]);
        if (added.length === 0) throw new HttpError(409, "this witness adds no new signature");
        if (added.some((k) => !p.signers.includes(k))) throw new HttpError(403, "the witness is signed by a key this change does not ask for");
        for (const k of added) p.witnesses[k] = witness;
        await store.saveProposal(p);
        await store.log(null, "change_approved", `${p.id} ${added.join(",")}`);
        return ok(view(p), 201);
      }
      if (seg[3] === "signed" && method === "GET") {
        const merged = await signatures.merge(p.unsignedTx, [...new Set(Object.values(p.witnesses))]);
        return ok({ tx: merged.tx, signers: merged.signers, complete: p.signers.every((k) => merged.signers.includes(k)) });
      }
      if (seg[3] === "submitted" && method === "POST") {
        if (p.status !== "open") throw new HttpError(409, `this change is ${p.status}`);
        const txHash = str(body, "txHash", 64).toLowerCase();
        if (!HEX64.test(txHash)) throw new HttpError(400, "txHash must be 64 hex characters");
        await store.saveProposal({ ...p, status: "submitted", txHash });
        await store.log(null, "change_submitted", `${p.id} ${txHash}`);
        return ok(view({ ...p, status: "submitted", txHash }));
      }
      if (seg[3] === "cancel" && method === "POST") {
        if (p.status !== "open") throw new HttpError(409, `this change is ${p.status}`);
        await store.saveProposal({ ...p, status: "cancelled" });
        await store.log(null, "change_cancelled", p.id);
        return ok(view({ ...p, status: "cancelled" }));
      }
      throw new HttpError(404, "not found");
    }

    // ------------------------------------------------------ deployments
    if (seg[1] === "deployments") {
      if (method === "POST" && seg.length === 2) {
        const record = checkRecord(body.record);
        const wallet = record.wallet.address;
        const existing = await store.getDeployment(wallet);
        if (existing) {
          if (JSON.stringify(existing.record) !== JSON.stringify(record)) throw new HttpError(409, "a different record is already published for this wallet");
          return ok({ wallet });
        }
        if (await store.countDeployments() >= MAX_DEPLOYMENTS) throw new HttpError(503, "this server is not taking new desks right now");
        await store.insertDeployment({
          wallet,
          record,
          adminKey: record.roles.admin.keyHash,
          memberKeys: [...new Set([...record.roles.approvers.map((a) => a.keyHash), ...adminKeyHashes(record.roles.admin)])],
          createdAt: new Date(now()).toISOString(),
        });
        await store.log(null, "desk_published", wallet);
        return ok({ wallet }, 201);
      }
      if (method === "GET" && seg.length === 2) {
        const member = (query.get("member") ?? "").toLowerCase();
        if (!KEY_HASH.test(member)) throw new HttpError(400, "member must be a 56-character key hash");
        const mine = await store.deploymentsFor(member);
        return ok(
          await Promise.all(
            mine.map(async (d) => ({
              wallet: d.wallet,
              record: d.record,
              name: (await store.listDesks(d.wallet))[0]?.name ?? null,
              createdAt: d.createdAt,
            })),
          ),
        );
      }
      if (method === "GET" && seg.length === 3) {
        const d = await store.getDeployment(seg[2]);
        if (!d) throw new HttpError(404, "no desk is published for that wallet");
        return ok({ wallet: d.wallet, record: d.record, name: (await store.listDesks(d.wallet))[0]?.name ?? null, createdAt: d.createdAt });
      }
    }

    // ----------------------------------------------------- invoices
    if (seg[1] === "invoices") {
      if (method === "POST" && seg.length === 2) {
        const desk = await deskOrFail(str(body, "deskId", 64));
        const amount = str(body, "amount", 30);
        if (!/^[1-9]\d*$/.test(amount)) throw new HttpError(400, "amount must be a positive integer of token units");
        const fileHash = str(body, "fileHash", 64).toLowerCase();
        if (!HEX64.test(fileHash)) throw new HttpError(400, "fileHash must be a SHA-256 as 64 hex characters");
        const dueDate = str(body, "dueDate", 10);
        if (!DATE.test(dueDate) || Number.isNaN(Date.parse(dueDate))) throw new HttpError(400, "dueDate must be YYYY-MM-DD");
        const lines = batchLines(body.lines, amount);
        const supplierAddress = lines ? lines[0].supplierAddress : str(body, "supplierAddress", 200);
        if (!supplierAddress.startsWith("addr")) throw new HttpError(400, "supplierAddress must be a bech32 address");
        const invoiceNumber = str(body, "invoiceNumber", 64);
        for (const i of await store.listInvoices(desk.id)) {
          if (i.invoiceNumber === invoiceNumber) throw new HttpError(409, "duplicate invoice number for this desk");
          if (i.fileHash === fileHash) throw new HttpError(409, "an invoice with this file hash already exists");
        }
        const invoice: Invoice = {
          id: randomUUID(),
          deskId: desk.id,
          invoiceNumber,
          fileHash,
          supplierAddress,
          amount,
          lines,
          unit: unitOf(body),
          dueDate,
          status: "registered",
          unsignedTx: null,
          requiredSigners: [],
          validUntil: null,
          txHash: null,
          createdAt: new Date(now()).toISOString(),
        };
        await store.insertInvoice(invoice);
        await store.log(invoice.id, "registered", invoiceNumber);
        return ok(await view(invoice), 201);
      }
      if (method === "GET" && seg.length === 2) {
        const deskId = query.get("deskId") ?? undefined;
        return ok(await Promise.all((await store.listInvoices(deskId)).map(view)));
      }
      const invoice = seg[2] ? await invoiceOrFail(seg[2]) : undefined;
      if (invoice) {
        const desk = await deskOrFail(invoice.deskId);

        if (method === "GET" && seg.length === 3) return ok(await view(invoice));

        // Attach the unsigned payment transaction built by the requester.
        if (method === "PUT" && seg[3] === "tx") {
          if (invoice.status !== "registered") throw new HttpError(409, "a transaction is already attached; reset the invoice to replace it");
          const unsignedTx = str(body, "unsignedTx", 64 * 1024).toLowerCase();
          if (!HEX.test(unsignedTx)) throw new HttpError(400, "unsignedTx must be hex");
          const requiredSigners = keyHashList(body, "requiredSigners");
          const outsiders = requiredSigners.filter((k) => !desk.approvers.includes(k));
          if (outsiders.length > 0) throw new HttpError(400, "requiredSigners must all be approvers of this desk");
          if (requiredSigners.length < desk.threshold) throw new HttpError(400, `at least ${desk.threshold} approvers must be required`);
          const validUntil = body.validUntil;
          if (!Number.isFinite(validUntil) || (validUntil as number) <= now()) throw new HttpError(400, "validUntil must be a future POSIX time in ms");
          let existing: string[];
          try {
            existing = (await signatures.merge(unsignedTx, [])).signers;
          } catch {
            throw new HttpError(400, "unsignedTx is not a valid transaction");
          }
          if (existing.length > 0) throw new HttpError(400, "the attached transaction must carry no signatures yet");
          await store.attachTx(invoice.id, unsignedTx, requiredSigners, validUntil as number);
          await store.log(invoice.id, "tx_attached", `required: ${requiredSigners.length}`);
          return ok(await view(await invoiceOrFail(invoice.id)));
        }

        // An approver's witness set, as returned by their wallet's signTx(tx, true).
        if (method === "POST" && seg[3] === "approvals") {
          if (invoice.status !== "awaiting_approval") throw new HttpError(409, `invoice is ${invoice.status}; it is not collecting signatures`);
          if (invoice.validUntil !== null && invoice.validUntil <= now()) throw new HttpError(410, "the transaction's validity window has passed; reset the invoice and rebuild it");
          const witness = str(body, "witness", 64 * 1024).toLowerCase();
          if (!HEX.test(witness)) throw new HttpError(400, "witness must be hex");
          const prior = await store.approvals(invoice.id);
          let merged: { tx: string; signers: string[] };
          try {
            merged = await signatures.merge(invoice.unsignedTx as string, [...prior.map((a) => a.witness), witness]);
          } catch {
            throw new HttpError(400, "the witness does not verify against this transaction");
          }
          const before = new Set(prior.map((a) => a.keyHash));
          const added = merged.signers.filter((k) => !before.has(k));
          if (added.length === 0) throw new HttpError(409, "this witness adds no new signature");
          const outsiders = added.filter((k) => !desk.approvers.includes(k));
          if (outsiders.length > 0) throw new HttpError(403, "the witness is signed by a key that is not an approver of this desk");
          // One row per signer; every row of a multi-key witness keeps the same witness text.
          for (const keyHash of added) {
            await store.insertApproval({ invoiceId: invoice.id, keyHash, witness, createdAt: new Date(now()).toISOString() });
            await store.log(invoice.id, "approved", keyHash);
          }
          const signed = new Set([...before, ...added]);
          if (invoice.requiredSigners.every((k) => signed.has(k))) {
            await store.setStatus(invoice.id, "ready");
            await store.log(invoice.id, "ready");
          }
          return ok(await view(await invoiceOrFail(invoice.id)), 201);
        }

        // The transaction with every collected signature merged in.
        if (method === "GET" && seg[3] === "signed") {
          if (!invoice.unsignedTx) throw new HttpError(409, "no transaction attached");
          const witnesses = [...new Set((await store.approvals(invoice.id)).map((a) => a.witness))];
          const merged = await signatures.merge(invoice.unsignedTx, witnesses);
          return ok({
            tx: merged.tx,
            signers: merged.signers,
            complete: invoice.requiredSigners.every((k) => merged.signers.includes(k)),
            validUntil: invoice.validUntil,
          });
        }

        // Record the submitted transaction hash.
        if (method === "POST" && seg[3] === "paid") {
          if (invoice.status !== "ready") throw new HttpError(409, "invoice is not ready to be paid");
          const txHash = str(body, "txHash", 64).toLowerCase();
          if (!HEX64.test(txHash)) throw new HttpError(400, "txHash must be 64 hex characters");
          await store.setStatus(invoice.id, "paid", txHash);
          await store.log(invoice.id, "paid", txHash);
          return ok(await view(await invoiceOrFail(invoice.id)));
        }

        if (method === "DELETE" && seg.length === 3) {
          if (invoice.status === "paid") throw new HttpError(409, "a paid payment cannot be deleted");
          await store.deleteInvoice(invoice.id);
          await store.log(null, "invoice_deleted", `${invoice.invoiceNumber} ${invoice.id}`);
          return ok({ deleted: invoice.id });
        }

        // Drop an expired or replaced transaction and its signatures.
        if (method === "POST" && seg[3] === "reset") {
          if (invoice.status === "paid") throw new HttpError(409, "a paid invoice cannot be reset");
          await store.resetTx(invoice.id);
          await store.log(invoice.id, "reset");
          return ok(await view(await invoiceOrFail(invoice.id)));
        }
      }
    }

    throw new HttpError(404, "not found");
  }

  /** Node `http` request listener. */
  async function forwardChain(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const cors = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
      "access-control-allow-headers": "content-type, authorization",
    };
    let target: string;
    try {
      target = chainTarget(url.pathname, req.method ?? "GET", url.search, deps.chainUpstream);
    } catch (e) {
      if (!(e instanceof ProxyRefused)) throw e;
      res.writeHead(403, { "content-type": "application/json", ...cors });
      res.end(JSON.stringify({ error: e.message }));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    if (req.method === "POST") {
      for await (const c of req) {
        size += (c as Buffer).length;
        if (size > MAX_BODY) throw new HttpError(413, "request body too large");
        chunks.push(c as Buffer);
      }
    }
    const read = async () => {
      const up = await fetch(target, {
        method: req.method,
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          ...(deps.chainToken ? { authorization: `Bearer ${deps.chainToken}` } : {}),
        },
        body: req.method === "POST" ? Buffer.concat(chunks) : undefined,
      });
      return { status: up.status, type: up.headers.get("content-type") ?? "application/json", data: Buffer.from(await up.arrayBuffer()) };
    };
    // Public providers drop a connection now and then. Only reads pass through
    // here, so asking once more is safe.
    const up = await read().catch(() => read());
    res.writeHead(up.status, { "content-type": up.type, ...cors });
    res.end(up.data);
  }

  return async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, {
        "content-type": "application/json",
        // No cookies or ambient credentials are used, so open CORS is safe.
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
        "access-control-allow-headers": "content-type, authorization",
      });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method === "OPTIONS") return send(204, {});
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname.startsWith("/api/chain/")) return await forwardChain(req, res, url);
      let body: Json = {};
      if (req.method === "POST" || req.method === "PUT") {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const c of req) {
          size += (c as Buffer).length;
          if (size > MAX_BODY) throw new HttpError(413, "request body too large");
          chunks.push(c as Buffer);
        }
        const text = Buffer.concat(chunks).toString("utf8");
        if (text.length > 0) {
          try {
            const parsed: unknown = JSON.parse(text);
            if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
            body = parsed as Json;
          } catch {
            throw new HttpError(400, "body must be a JSON object");
          }
        }
      }
      const token = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
      const out = await route(req.method ?? "GET", url.pathname, url.searchParams, body, token);
      send(out.status, out.body);
    } catch (e) {
      if (e instanceof HttpError) return send(e.status, { error: e.message });
      // Never leak internals; the cause stays in the server log.
      console.error(e);
      send(500, { error: "internal error" });
    }
  };
}
