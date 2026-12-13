import { KoiosProvider, MeshTxBuilder, MeshWallet, type UTxO } from "@meshsdk/core";

import { buildSweep } from "../deploy/build.js";
import type { DeploymentRecord } from "../deploy/record.js";
import type { Store } from "./db.js";
import { type ChainView, WATCHED } from "./webhooks.js";

// The relayer collects for shops: when money waits at an order's address, it
// sends the collection itself. Its wallet holds only ADA for network fees. It
// has no say over the money: the account's contract lets it move into the desk
// and nowhere else, so a stolen relayer key loses what is in this wallet and
// nothing of any desk's.
//
// On the test network the same wallet also holds some mock USDCx, to give to
// people trying the product. Collections spend only its plain-ADA outputs and
// gifts only its token outputs, so neither can use up the other.

/** Below this (smallest units) a payment is left for a person: every collection costs the relayer a fee. */
export const MIN_AUTO_COLLECT = 1_000_000n;
/** After a try, leave the account alone while the network catches up. */
const QUIET_MS = 3 * 60_000;
/** What one request for test money gets: 1,000 mock USDCx (6 decimals). */
export const FAUCET_UNITS = 1_000_000_000n;
/** ADA that must travel with a token, and the least an output needs to pay for a gift and keep its change. */
const GIFT_LOVELACE = 1_300_000n;
const GIFT_SOURCE_LOVELACE = 3_000_000n;
/** An output just spent still shows as unspent for a while; leave it alone this long. */
const SPENT_MS = 5 * 60_000;

const held = (u: UTxO, unit: string) => BigInt(u.output.amount.find((a) => a.unit === unit)?.quantity ?? 0);

/** The outputs a collection may spend: ADA and nothing else. */
export const adaOnly = (utxos: UTxO[]) => utxos.filter((u) => u.output.amount.every((a) => a.unit === "lovelace"));

/** An output to pay the next gift from, skipping those just used. */
export function pickGiftSource(utxos: UTxO[], unit: string, spentUntil: Map<string, number>, now: number): UTxO | undefined {
  return utxos.find(
    (u) => held(u, unit) >= FAUCET_UNITS && held(u, "lovelace") >= GIFT_SOURCE_LOVELACE && (spentUntil.get(`${u.input.txHash}#${u.input.outputIndex}`) ?? 0) <= now,
  );
}

export type Relayer = {
  address: string;
  /** Send the collection for an order; returns the transaction id. */
  collect(record: DeploymentRecord, order: string): Promise<string>;
  /** Send mock test money to someone trying the product; returns the transaction id. */
  give(to: string, unit: string): Promise<string>;
};

export async function meshRelayer(words: string[], koiosToken?: string): Promise<Relayer> {
  const provider = koiosToken ? new KoiosProvider("preprod", koiosToken) : new KoiosProvider("preprod");
  const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  const spentUntil = new Map<string, number>();
  return {
    address,
    async give(to, unit) {
      const source = pickGiftSource(await provider.fetchAddressUTxOs(address), unit, spentUntil, Date.now());
      if (!source) throw new Error("no test money is free to send right now");
      // Marked before the first await that follows, so two requests cannot take the same output.
      spentUntil.set(`${source.input.txHash}#${source.input.outputIndex}`, Date.now() + SPENT_MS);
      const tx = await new MeshTxBuilder({ fetcher: provider, submitter: provider })
        .txOut(to, [
          { unit: "lovelace", quantity: String(GIFT_LOVELACE) },
          { unit, quantity: String(FAUCET_UNITS) },
        ])
        .changeAddress(address)
        .selectUtxosFrom([source])
        .complete();
      return wallet.submitTx(await wallet.signTx(tx));
    },
    async collect(record, order) {
      const utxos = adaOnly(await provider.fetchAddressUTxOs(address));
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
