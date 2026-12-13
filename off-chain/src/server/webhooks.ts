import { createHmac } from "node:crypto";
import { lookup } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

import { KoiosSource, listDeposits } from "../audit.js";
import { validOrderId, virtualAccountAddress } from "../virtualAccount.js";
import type { DeploymentRecord } from "../deploy/record.js";
import type { Store } from "./db.js";

// Webhooks: tell a shop's server when money arrives. The server watches the chain
// for desks that gave it an address to call, keeps each event once, and posts it
// signed until the shop answers 2xx. A shop can always check a payment against
// the chain itself; a webhook only saves it from having to keep asking.

export type WebhookEvent = {
  id: string;
  type: "account.funded" | "payment.received" | "ping";
  desk: string;
  order: string | null;
  /** Smallest units (6 decimals), of `unit`. */
  amount: string;
  unit: string;
  tx: string | null;
  at: string;
  /** For an order with a virtual account: the amount it was created for. */
  expected: string | null;
  /** True only when what is in the desk for the order covers that amount. Money merely arriving settles nothing. */
  settled: boolean | null;
};

/** How many of a desk's newest accounts are watched. */
export const WATCHED = 500;

/** Minutes to wait before each further try; after the last the event is left undelivered. */
const BACKOFF_MINUTES = [1, 5, 15, 60, 240];
export const MAX_ATTEMPTS = BACKOFF_MINUTES.length + 1;

// ---------------------------------------------------------- where we will call
// The address comes from a stranger, so the server must not be talked into
// calling itself or anything on its own network.

const blocked = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) {
  blocked.addSubnet(net, bits, "ipv4");
}

export function isPublicAddress(ip: string): boolean {
  if (isIP(ip) === 4) return !blocked.check(ip, "ipv4");
  // IPv6: only ordinary global addresses, so loopback, local and IPv4-mapped forms are all refused.
  return isIP(ip) === 6 && /^[23][0-9a-f]{3}:/i.test(ip);
}

export function webhookUrlProblem(url: string, allowLocal = false): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "that is not a web address";
  }
  if (u.username || u.password) return "the address must not carry a user name or password";
  if (allowLocal) return u.protocol === "https:" || u.protocol === "http:" ? null : "the address must start with https://";
  if (u.protocol !== "https:") return "the address must start with https://";
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || (isIP(host) && !isPublicAddress(host))) return "the address must be reachable on the public internet";
  return null;
}

export function signatureOf(secret: string, timestamp: number, body: string): string {
  return `t=${timestamp},v1=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

/** Post once. Redirects are not followed, and the address is checked again as it is looked up. */
export function post(url: string, body: string, headers: Record<string, string>, allowLocal = false): Promise<number> {
  const problem = webhookUrlProblem(url, allowLocal);
  if (problem) return Promise.reject(new Error(problem));
  const guarded: LookupFunction = (hostname, options, callback) => {
    lookup(hostname, { ...options, all: true }, (err, found) => {
      if (err) return callback(err, "", 4);
      if (!allowLocal && found.some((a) => !isPublicAddress(a.address))) return callback(new Error("that name points to a private address"), "", 4);
      if (options.all) return (callback as unknown as (e: null, a: typeof found) => void)(null, found);
      callback(null, found[0].address, found[0].family);
    });
  };
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = (u.protocol === "https:" ? httpsRequest : httpRequest)(u, { method: "POST", lookup: guarded, timeout: 8000, headers: { ...headers, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), "user-agent": "mensa-webhooks" } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("timeout", () => req.destroy(new Error("no answer in 8 seconds")));
    req.on("error", reject);
    req.end(body);
  });
}

// ------------------------------------------------------------------- the chain

export type ChainView = {
  deposits(record: DeploymentRecord): Promise<{ txHash: string; requestId: string; amount: bigint; unit: string; blockTime: number }[]>;
  /** Outputs waiting at these addresses that hold `unit`. */
  waiting(addresses: string[], unit: string): Promise<{ address: string; ref: string; amount: bigint; txHash: string; blockTime: number }[]>;
};

export function koiosView(base = "https://preprod.koios.rest/api/v1", token?: string): ChainView {
  const source = new KoiosSource(base, { token });
  return {
    deposits: (r) => listDeposits({ source, walletAddress: r.wallet.address, assetUnit: r.asset.unit, moreUnits: (r.moreAssets ?? []).map((a) => a.unit), treasuryAddress: r.roles.treasury.address, accountOf: (order) => (validOrderId(order) ? virtualAccountAddress(r.desk.config, order, r.networkId) : null), maxPages: 1 }),
    async waiting(addresses, unit) {
      const found = [];
      // Fifty at a time: the public index refuses large requests.
      for (let i = 0; i < addresses.length; i += 50) {
        const res = await fetch(`${base}/address_utxos`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ _addresses: addresses.slice(i, i + 50), _extended: true }) });
        if (!res.ok) throw new Error(`the chain index answered ${res.status}`);
        const rows = (await res.json()) as { address: string; tx_hash: string; tx_index: number; block_time: number; asset_list: { policy_id: string; asset_name: string | null; quantity: string }[] | null }[];
        for (const u of rows) {
          const amount = (u.asset_list ?? []).filter((a) => a.policy_id + (a.asset_name ?? "") === unit).reduce((n, a) => n + BigInt(a.quantity), 0n);
          if (amount > 0n) found.push({ address: u.address, ref: `${u.tx_hash}#${u.tx_index}`, amount, txHash: u.tx_hash, blockTime: u.block_time });
        }
      }
      return found;
    },
  };
}

// ----------------------------------------------------------------- the watcher

export type WatcherDeps = {
  store: Store;
  chain: ChainView;
  recordOf(wallet: string): Promise<DeploymentRecord | undefined>;
  now?: () => number;
  allowLocal?: boolean;
};

/** Note what is new on the chain for every desk that wants to be told. */
async function collect(deps: WatcherDeps, now: number): Promise<void> {
  for (const hook of await deps.store.listWebhooks()) {
    const record = await deps.recordOf(hook.wallet);
    if (!record) continue;
    try {
      // Only what happened since the address was given: no history is replayed.
      const since = Math.floor(Date.parse(hook.createdAt) / 1000) - 60;
      const events: WebhookEvent[] = [];
      const accounts = await deps.store.listAccounts(hook.wallet, WATCHED);
      // An account a checkout page asked for carries no price ("0"), so nothing is called settled for it.
      const asked = new Map(accounts.filter((a) => a.amount !== "0").map((a) => [a.order, BigInt(a.amount)]));
      const deposits = await deps.chain.deposits(record);
      const inDesk = (order: string) => deposits.filter((d) => d.requestId === order && d.unit === record.asset.unit).reduce((n, d) => n + d.amount, 0n);
      for (const d of deposits) {
        if (d.blockTime < since) continue;
        const expected = asked.get(d.requestId);
        events.push({ expected: expected?.toString() ?? null, settled: expected === undefined ? null : inDesk(d.requestId) >= expected, id: `payment:${d.txHash}`, type: "payment.received", desk: hook.wallet, order: d.requestId, amount: d.amount.toString(), unit: d.unit, tx: d.txHash, at: new Date(d.blockTime * 1000).toISOString() });
      }
      if (accounts.length > 0) {
        const byAddress = new Map(accounts.map((a) => [a.address, a.order]));
        for (const u of await deps.chain.waiting([...byAddress.keys()], record.asset.unit)) {
          if (u.blockTime < since) continue;
          events.push({ expected: asked.get(byAddress.get(u.address)!)?.toString() ?? null, settled: asked.has(byAddress.get(u.address)!) ? false : null, id: `funded:${u.ref}`, type: "account.funded", desk: hook.wallet, order: byAddress.get(u.address) ?? null, amount: u.amount.toString(), unit: record.asset.unit, tx: u.txHash, at: new Date(u.blockTime * 1000).toISOString() });
        }
      }
      for (const e of events) await deps.store.addWebhookEvent(hook.wallet, e.id, JSON.stringify(e), now);
    } catch (e) {
      console.error(`webhooks: could not read the chain for a desk: ${e instanceof Error ? e.message : e}`);
    }
  }
}

/** Send everything that is due. */
export async function deliver(deps: WatcherDeps): Promise<void> {
  const now = deps.now?.() ?? Date.now();
  for (const due of await deps.store.dueWebhookEvents(now, MAX_ATTEMPTS)) {
    const hook = await deps.store.getWebhook(due.wallet);
    if (!hook) continue;
    const at = Math.floor(now / 1000);
    let status = "";
    let ok = false;
    try {
      const code = await post(hook.url, due.payload, { "mensa-signature": signatureOf(hook.secret, at, due.payload) }, deps.allowLocal);
      status = `HTTP ${code}`;
      ok = code >= 200 && code < 300;
    } catch (e) {
      status = e instanceof Error ? e.message.slice(0, 120) : "could not send";
    }
    const wait = BACKOFF_MINUTES[due.attempts] ?? 0;
    await deps.store.noteWebhookAttempt(due.wallet, due.eventId, { attempts: due.attempts + 1, status, deliveredAt: ok ? now : null, nextAt: now + wait * 60_000 });
  }
}

export async function watchOnce(deps: WatcherDeps): Promise<void> {
  await collect(deps, deps.now?.() ?? Date.now());
  await deliver(deps);
}

/** Look every `everyMs`, never twice at once. Returns a function that stops it. */
export function startWatcher(deps: WatcherDeps, everyMs = 30_000): () => void {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void watchOnce(deps)
      .catch((e) => console.error("webhooks:", e instanceof Error ? e.message : e))
      .finally(() => (busy = false));
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
