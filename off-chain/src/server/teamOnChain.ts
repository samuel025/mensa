// The team a desk has on chain, read by the server itself. A request can only ask
// for a re-read, never say who the approvers are.
import { decodeSettings, settingsFromData, type Team } from "../deploy/settingsDatum.js";
import type { DeploymentRecord } from "../deploy/record.js";
import { DEFAULT_UPSTREAM } from "./chainProxy.js";

type Utxo = {
  asset_list?: { policy_id: string; asset_name: string }[] | null;
  inline_datum?: { bytes?: string | null; value?: unknown } | null;
};

export function teamReader(upstream = DEFAULT_UPSTREAM, token?: string, fetcher: typeof fetch = fetch) {
  return async (record: DeploymentRecord): Promise<Team> => {
    const { address, policy, tokenName } = record.settings;
    const res = await fetcher(`${upstream.replace(/\/+$/, "")}/address_utxos`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ _addresses: [address], _extended: true }),
    });
    if (!res.ok) throw new Error(`the chain could not be read (${res.status})`);
    const found = ((await res.json()) as Utxo[]).find((u) => (u.asset_list ?? []).some((a) => a.policy_id === policy && a.asset_name === tokenName));
    const datum = found?.inline_datum;
    if (!datum || (!datum.value && !datum.bytes)) throw new Error("the desk's settings were not found on the chain");
    return (datum.value ? settingsFromData(datum.value) : decodeSettings(datum.bytes!)).current;
  };
}
