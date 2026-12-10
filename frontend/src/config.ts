// Runtime configuration. Everything is optional: a blank value turns the
// matching screen into a "not configured" state instead of a failure.

import { deployment } from "./lib/deployment";

const env = import.meta.env;

/** Local devnet endpoint from the root .env (INDEXER_URL) wins over the public provider. */
const chainUrl = __INDEXER_URL__ || env.VITE_CHAIN_URL || "";
const chainUrlFromDevnet = Boolean(__INDEXER_URL__);

export const config = {
  apiUrl: (env.VITE_API_URL || "http://localhost:8787").replace(/\/+$/, ""),
  chainUrl,
  chainUrlFromDevnet,
  walletAddress: env.VITE_WALLET_ADDRESS || deployment?.wallet.address || "",
  treasuryAddress: env.VITE_TREASURY_ADDRESS || deployment?.roles.treasury.address || "",
  assetUnit: env.VITE_ASSET_UNIT || deployment?.asset.unit || "",
  feeBps: Number(env.VITE_FEE_BPS || deployment?.desk.config.feeBps || 50),
  repoUrl: "https://github.com/samuel025/mensa",
  /** Decimals of the payment token (USDCx has six). */
  decimals: 6,
};

export const deskConfigured = Boolean(config.walletAddress && config.treasuryAddress && config.assetUnit);
