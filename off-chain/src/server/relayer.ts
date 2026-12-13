import { KoiosProvider, MeshWallet } from "@meshsdk/core";

import { buildSweep } from "../deploy/build.js";
import type { DeploymentRecord } from "../deploy/record.js";
import type { Store } from "./db.js";
import { type ChainView, WATCHED } from "./webhooks.js";

// The relayer collects for shops: when money waits at an order's address, it
// sends the collection itself. Its wallet holds only ADA for network fees. It
// has no say over the money: the account's contract lets it move into the desk
// and nowhere else, so a stolen relayer key loses its own ADA and nothing more.

/** Below this (smallest units) a payment is left for a person: every collection costs the relayer a fee. */
export const MIN_AUTO_COLLECT = 1_000_000n;
/** After a try, leave the account alone while the network catches up. */
const QUIET_MS = 3 * 60_000;

export type Relayer = {
  address: string;
  /** Send the collection for an order; returns the transaction id. */
  collect(record: DeploymentRecord, order: string): Promise<string>;
};

export async function meshRelayer(words: string[], koiosToken?: string): Promise<Relayer> {
  const provider = koiosToken ? new KoiosProvider("preprod", koiosToken) : new KoiosProvider("preprod");
  const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  return {
    address,
    async collect(record, order) {
      const utxos = await provider.fetchAddressUTxOs(address);
      if (utxos.length === 0) throw new Error("the relayer's wallet has no ADA");
      const { tx } = await buildSweep({ record, provider: provider as never, order, payer: { address, utxos } });
      return wallet.submitTx(await wallet.signTx(tx, true));
    },
  };
}

export type RelayerDeps = {
  store: Store;
  chain: Pick<ChainView, "waiting">;
  relayer: Relayer;
  recordOf(wallet: string): Promise<DeploymentRecord | undefined>;
  /** When each address may next be tried; kept between passes. */
  quietUntil: Map<string, number>;
  now?: () => number;
  log?: (line: string) => void;
};

/**
 * Collect what is waiting. One collection per pass: every one spends a desk's
 * single wallet output and the relayer's own change, so a second would collide.
 */
export async function relayOnce(deps: RelayerDeps): Promise<string | null> {
  const now = deps.now?.() ?? Date.now();
  const log = deps.log ?? ((line: string) => console.log(line));
  for (const wallet of await deps.store.walletsWithAccounts()) {
    const record = await deps.recordOf(wallet);
    if (!record) continue;
    try {
      const accounts = await deps.store.listAccounts(wallet, WATCHED);
      const orderAt = new Map(accounts.map((a) => [a.address, a.order]));
      const found = await deps.chain.waiting([...orderAt.keys()], record.asset.unit);
      const held = new Map<string, bigint>();
      for (const u of found) held.set(u.address, (held.get(u.address) ?? 0n) + u.amount);
      for (const [address, amount] of held) {
        const order = orderAt.get(address);
        if (!order || amount < MIN_AUTO_COLLECT || (deps.quietUntil.get(address) ?? 0) > now) continue;
        deps.quietUntil.set(address, now + QUIET_MS);
        const tx = await deps.relayer.collect(record, order);
        log(`relayer: collected order ${order} in ${tx}`);
        return tx;
      }
    } catch (e) {
      log(`relayer: could not collect for a desk: ${e instanceof Error ? e.message : JSON.stringify(e)}`);
    }
  }
  return null;
}

export function startRelayer(deps: Omit<RelayerDeps, "quietUntil">, everyMs = 30_000): () => void {
  const quietUntil = new Map<string, number>();
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void relayOnce({ ...deps, quietUntil })
      .catch((e) => console.error("relayer:", e instanceof Error ? e.message : e))
      .finally(() => (busy = false));
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
