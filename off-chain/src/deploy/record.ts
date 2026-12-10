import {
  settingsScript,
  settingsScriptAddress,
  smartWalletScript,
  smartWalletScriptAddress,
} from "@contracts-library/meshjs";
import type { PlutusScript } from "@meshsdk/core";

import { buildDesk, type Desk, type DeskConfig } from "../desk.js";
import type { DeskRefs } from "../deskParts.js";

// The deployment record: everything needed to find and rebuild a deployed desk
// without any secret. It is written by `runDeploy`, committed under
// `deployments/`, and read by the payment tools and the web app.

export type OutRef = { txHash: string; outputIndex: number };

export type DeploymentRecord = {
  /** "preprod" for the public test network, "devnet" for a local rehearsal. */
  network: "preprod" | "devnet";
  networkId: 0 | 1;
  createdAt: string;
  asset: { policy: string; name: string; unit: string; mock: boolean; decimals: number };
  roles: {
    admin: { address: string; keyHash: string };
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
  const admin = { kind: "key" as const, hash: r.roles.admin.keyHash };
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
