import { type Admin, adminCredential } from "../adminPolicy.js";
import {
  settingsScript,
  settingsScriptAddress,
  smartWalletScript,
  smartWalletScriptAddress,
} from "@contracts-library/meshjs";
import type { PlutusScript } from "@meshsdk/core";

import { buildDesk, currencyConfigs, type CurrencyConfig, type Desk, type DeskConfig } from "../desk.js";
import type { DeskRefs } from "../deskParts.js";

// The deployment record: everything needed to find and rebuild a deployed desk
// without any secret. It is written by `runDeploy`, committed under
// `deployments/`, and read by the payment tools and the web app.

export type OutRef = { txHash: string; outputIndex: number };

export type RecordAsset = { policy: string; name: string; unit: string; mock: boolean; decimals: number };

export type Currency = RecordAsset & {
  /** What to call it: the token's asset name read as text. Anyone can reuse a name, so `unit` is what identifies it. */
  symbol: string;
  tokenCap: CurrencyConfig["tokenCap"];
};

/** The asset name as text when it is short printable ASCII, else a generic word. */
export function symbolOf(assetName: string): string {
  const text = (assetName.match(/../g) ?? []).map((h) => String.fromCharCode(parseInt(h, 16))).join("");
  return /^[A-Za-z0-9._-]{1,12}$/.test(text) ? text : "tokens";
}

/** Every currency of a desk, the main one first. */
export function currenciesOf(r: DeploymentRecord): Currency[] {
  const assets = [r.asset, ...(r.moreAssets ?? [])];
  return currencyConfigs(r.desk.config).map((c, i) => {
    const a = assets[i];
    if (!a || a.unit !== c.asset.policy + c.asset.name) throw new Error("the record's currencies do not match its desk");
    return { ...a, symbol: symbolOf(a.name), tokenCap: c.tokenCap };
  });
}

export type DeploymentRecord = {
  /** "preprod" for the public test network, "devnet" for a local rehearsal. */
  network: "preprod" | "devnet";
  networkId: 0 | 1;
  createdAt: string;
  /** The main currency. */
  asset: RecordAsset;
  /** Further currencies, in the order of `desk.config.moreCurrencies`; absent for a single-currency desk. */
  moreAssets?: RecordAsset[];
  roles: {
    /** The person who created the desk; `shared` says when more than their key is needed. */
    admin: { address: string } & Admin;
    approvers: { address: string; keyHash: string }[];
    treasury: { address: string };
    suppliers: { address: string }[];
    requester: { address: string };
    /** Holds the reference-script outputs; nothing is ever spent from it. */
    refHolder: { address: string };
  };
  settings: {
    seed: OutRef;
    policy: string;
    tokenName: string;
    address: string;
    utxo: OutRef;
    threshold: number;
    applyDelayMs: number;
  };
  wallet: {
    seed: OutRef;
    hash: string;
    address: string;
    tokenName: string;
    /** The wallet UTxO as minted; it moves with every payment, find the current one by NFT. */
    initialUtxo: OutRef;
  };
  desk: { config: DeskConfig; hashes: Desk["hashes"] };
  references: DeskRefs;
  transactions: { token?: string; settings: string; references: string[]; mint: string; deposit: string };
};

export type LoadedDeployment = {
  settings: PlutusScript;
  settingsAddress: string;
  wallet: PlutusScript;
  walletAddress: string;
  desk: Desk;
  refs: DeskRefs;
};

/** Rebuild the scripts from a record and check they are the ones that were deployed. */
export function loadDeployment(r: DeploymentRecord): LoadedDeployment {
  const admin = adminCredential(r.roles.admin);
  const settings = settingsScript({
    seedUtxo: r.settings.seed,
    proposeAuth: admin,
    applyAuth: admin,
    applyDelay: r.settings.applyDelayMs,
    settingsTokenName: r.settings.tokenName,
  });
  const wallet = smartWalletScript({
    seedUtxo: r.wallet.seed,
    settingsPolicy: r.settings.policy,
    settingsTokenName: r.settings.tokenName,
    walletTokenName: r.wallet.tokenName,
    admin,
  });
  currenciesOf(r);
  const desk = buildDesk(r.desk.config);
  const walletAddress = smartWalletScriptAddress(wallet, r.networkId);
  const settingsAddress = settingsScriptAddress(settings, r.networkId);
  if (walletAddress !== r.wallet.address) throw new Error("the record's wallet address does not match its parameters");
  if (settingsAddress !== r.settings.address) throw new Error("the record's settings address does not match its parameters");
  for (const [k, h] of Object.entries(desk.hashes)) {
    if (r.desk.hashes[k as keyof Desk["hashes"]] !== h) throw new Error(`the record's ${k} script hash does not match its parameters`);
  }
  return { settings, settingsAddress, wallet, walletAddress, desk, refs: r.references };
}
