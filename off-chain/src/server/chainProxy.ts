// Read-only pass-through to a Koios endpoint, for the browser app.
//
// Koios answers a browser's preflight but leaves the CORS header off the real
// response, so a page cannot read from it directly. The backend forwards the
// handful of read endpoints the transaction builder needs. It forwards nothing
// that writes: transactions are submitted by the approver's own wallet.

export const DEFAULT_UPSTREAM = "https://preprod.koios.rest/api/v1";

const READ_ENDPOINTS = new Set([
  "address_info",
  "asset_history",
  "address_utxos",
  "utxo_info",
  "tx_info",
  "tx_utxos",
  "tx_cbor",
  "tx_status",
  "address_txs",
  "epoch_params",
  "epoch_info",
  "cli_protocol_params",
  "tip",
  "genesis",
  "ogmios", // script evaluation: a read, nothing is submitted
]);

export class ProxyRefused extends Error {}

/** The upstream URL for `/api/chain/<endpoint>`, or a refusal. */
export function chainTarget(path: string, method: string, search: string, upstream = DEFAULT_UPSTREAM): string {
  if (method !== "GET" && method !== "POST") throw new ProxyRefused("method not allowed");
  const prefix = "/api/chain/";
  if (!path.startsWith(prefix)) throw new ProxyRefused("not a chain path");
  const endpoint = path.slice(prefix.length);
  if (!READ_ENDPOINTS.has(endpoint)) throw new ProxyRefused(`endpoint not allowed: ${endpoint.slice(0, 40)}`);
  return `${upstream.replace(/\/+$/, "")}/${endpoint}${search}`;
}
