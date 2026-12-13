import { BlockfrostSource, KoiosSource, type ReceiptSource } from "@mensa/audit";

import { config } from "../config";

// Which chain provider the app reads through, and the key you supply for it.
//
//   koios      (default) reads go through the Mensa backend's pass-through,
//              because Koios sends no CORS header on real responses. A key is
//              optional; if you give one it is used by the backend, not the page.
//   blockfrost the page talks to Blockfrost directly with your project id, or
//              to any Blockfrost-compatible URL (Demeter, Yaci Store).
//
// A local devnet (INDEXER_URL in the root .env) wins over both.

export type ProviderKind = "koios" | "blockfrost" | "local";

const env = import.meta.env;

export const providerKind: ProviderKind = config.chainUrlFromDevnet
  ? "local"
  : env.VITE_PROVIDER === "blockfrost" || (!env.VITE_PROVIDER && env.VITE_CHAIN_URL)
    ? "blockfrost"
    : "koios";

const BLOCKFROST_PREPROD = "https://cardano-preprod.blockfrost.io/api/v0";
const key = env.VITE_PROVIDER_KEY || env.VITE_CHAIN_KEY || undefined;

/** False when the chosen provider needs a key or URL that has not been supplied. */
export const providerReady = providerKind !== "blockfrost" || Boolean(key || env.VITE_CHAIN_URL);

export const providerLabel =
  providerKind === "local" ? "local devnet" : providerKind === "blockfrost" ? "Blockfrost-compatible API" : "Koios via the Mensa backend";

export function receiptSource(): ReceiptSource {
  if (providerKind === "local") return new BlockfrostSource(config.chainUrl);
  if (providerKind === "blockfrost") return new BlockfrostSource(env.VITE_CHAIN_URL || BLOCKFROST_PREPROD, { projectId: key });
  return new KoiosSource(`${config.apiUrl}/api/chain`);
}

/** The Mesh provider the payment builder uses, loaded on demand with the chain library. */
export async function builderProvider() {
  const mesh = await import("@meshsdk/core");
  if (providerKind === "blockfrost") {
    if (env.VITE_CHAIN_URL && !key) return new mesh.BlockfrostProvider(env.VITE_CHAIN_URL);
    if (!key) throw new Error("Set VITE_PROVIDER_KEY to your Blockfrost project id.");
    return new mesh.BlockfrostProvider(key);
  }
  const koios = new mesh.KoiosProvider(`${config.apiUrl}/api/chain`);
  // Built from a URL, Mesh sends "Authorization: Bearer undefined"; the backend adds the real key if there is one.
  const http = (koios as unknown as { _axiosInstance: { interceptors: { request: { use(f: (c: { headers: { delete(k: string): void } }) => unknown): void } } } })._axiosInstance;
  http.interceptors.request.use((c) => {
    c.headers.delete("Authorization");
    return c;
  });
  remember((koios as unknown as { _axiosInstance: Getter })._axiosInstance);
  return koios;
}

// Building one transaction asks for the network's settings several times, each a
// round trip through the backend. They change once in five days, so keep them.
type Getter = { get: (url: string, ...rest: unknown[]) => Promise<unknown> };
const kept = new Map<string, { at: number; answer: Promise<unknown> }>();

function remember(http: Getter) {
  const get = http.get.bind(http);
  http.get = (url, ...rest) => {
    const keep = /^tip$/.test(url) ? 60_000 : /^epoch_params\?/.test(url) ? 30 * 60_000 : 0;
    if (!keep) return get(url, ...rest);
    const had = kept.get(url);
    if (had && Date.now() - had.at < keep) return had.answer;
    const answer = get(url, ...rest);
    kept.set(url, { at: Date.now(), answer });
    answer.catch(() => kept.delete(url));
    return answer;
  };
}
