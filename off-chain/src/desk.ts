import {
  assetAllowListScript,
  type AssetList,
  feeCapScript,
  fullRecipientAllowListScript,
  lovelaceSpendingPeriodLimitScript,
  spendingPeriodStateToData,
  type WalletDatum,
} from "@contracts-library/meshjs";
import { type PlutusScript, resolveScriptHash } from "@meshsdk/core";

import {
  type AssetPeriodState,
  assetPeriodStateToData,
  assetSpendingPeriodLimitScript,
  INITIAL_ASSET_PERIOD_STATE,
} from "./assetPeriodLimit.js";
import { treasuryFeeScript } from "./treasuryFee.js";

// The placeholder change address Mesh's input selector uses while it estimates
// the fee. A strict recipient allow-list sees that provisional output, so it
// has to be listed even though the final transaction never pays it. Copied from
// the contracts-library e2e suite (Apache-2.0).
export const FEE_ESTIMATION_CHANGE_ADDRESS =
  "addr_test1qqydn46r6mhge0kfpqmt36m6q43knzsd9ga32n96m89px3nuzcjqw982pcftgx53fu5527z2cj2tkx2h8ux2vxsg475qypp3m9";

/** Everything that defines one payment desk (one Smart Wallet). */
export type DeskConfig = {
  /** Script hash of the Smart Wallet (its NFT policy id). */
  walletHash: string;
  /** Hex asset name of the wallet NFT. */
  walletTokenName: string;
  /** Payee addresses (bech32) the wallet may pay. */
  suppliers: string[];
  /** Mensa treasury address that receives the fee output. */
  treasuryAddress: string;
  /** Addresses that fund fees and take change; listed so the chain accepts them. */
  payerAddresses: string[];
  /** The one stablecoin the wallet may move. */
  asset: { policy: string; name: string };
  /** Per-period cap on that stablecoin, in token units. */
  tokenCap: { interval: number; maxSpend: number; previous?: string };
  /** Per-period cap on ADA leaving the wallet, in lovelace. */
  adaCap: { interval: number; maxSpend: number };
  /** Highest transaction fee (lovelace) a spend may pay. */
  maxFee: number;
  /** Treasury fee in basis points of the amount paid out; enforced on chain. */
  feeBps: number;
};

export type DeskState = {
  token: AssetPeriodState;
  ada: AssetPeriodState;
};

export const INITIAL_DESK_STATE: DeskState = {
  token: INITIAL_ASSET_PERIOD_STATE,
  ada: { period: 0, accSpend: 0 },
};

export type Desk = {
  config: DeskConfig;
  /** Delegated spender scripts, to be registered at mint and invoked on every spend. */
  scripts: {
    recipients: PlutusScript;
    assets: PlutusScript;
    tokenCap: PlutusScript;
    adaCap: PlutusScript;
    feeCap: PlutusScript;
    treasuryFee: PlutusScript;
  };
  /** All spender scripts as a list, in a stable order. */
  all: PlutusScript[];
  hashes: {
    recipients: string;
    assets: string;
    tokenCap: string;
    adaCap: string;
    feeCap: string;
    treasuryFee: string;
  };
};

const hashOf = (s: PlutusScript) => resolveScriptHash(s.code, s.version);

/** Build the six delegated scripts for a desk. Pure: no chain access. */
export function buildDesk(config: DeskConfig): Desk {
  const wallet = { kind: "script" as const, hash: config.walletHash };
  // Sorted, so the same set of addresses always gives the same script hash.
  const allowedAddresses = [
    ...new Set([
      ...config.suppliers,
      config.treasuryAddress,
      ...config.payerAddresses,
      FEE_ESTIMATION_CHANGE_ADDRESS,
    ]),
  ].sort();
  const allowedAssets: AssetList = [[config.asset.policy, [config.asset.name]]];

  const recipients = fullRecipientAllowListScript({
    wallet,
    walletTokenName: config.walletTokenName,
    allowed: allowedAddresses,
  });
  const assets = assetAllowListScript({
    wallet,
    walletTokenName: config.walletTokenName,
    allowed: allowedAssets,
  });
  const tokenCap = assetSpendingPeriodLimitScript({
    walletHash: config.walletHash,
    walletTokenName: config.walletTokenName,
    assetPolicy: config.asset.policy,
    assetName: config.asset.name,
    interval: config.tokenCap.interval,
    maxSpend: config.tokenCap.maxSpend,
    previous: config.tokenCap.previous,
  });
  const adaCap = lovelaceSpendingPeriodLimitScript({
    wallet,
    walletTokenName: config.walletTokenName,
    interval: config.adaCap.interval,
    maxSpend: config.adaCap.maxSpend,
  });
  const feeCap = feeCapScript({
    wallet,
    walletTokenName: config.walletTokenName,
    maxFee: config.maxFee,
  });
  const treasuryFee = treasuryFeeScript({
    walletHash: config.walletHash,
    walletTokenName: config.walletTokenName,
    treasuryAddress: config.treasuryAddress,
    assetPolicy: config.asset.policy,
    assetName: config.asset.name,
    feeBps: config.feeBps,
  });

  return {
    config,
    scripts: { recipients, assets, tokenCap, adaCap, feeCap, treasuryFee },
    all: [recipients, assets, tokenCap, adaCap, feeCap, treasuryFee],
    hashes: {
      recipients: hashOf(recipients),
      assets: hashOf(assets),
      tokenCap: hashOf(tokenCap),
      adaCap: hashOf(adaCap),
      feeCap: hashOf(feeCap),
      treasuryFee: hashOf(treasuryFee),
    },
  };
}

/** The wallet datum for a desk in a given period state. */
export function deskDatum(desk: Desk, state: DeskState): WalletDatum {
  return {
    spenders: [
      { scriptHash: desk.hashes.recipients, data: 0 },
      { scriptHash: desk.hashes.assets, data: 0 },
      {
        scriptHash: desk.hashes.tokenCap,
        data: assetPeriodStateToData(state.token),
      },
      {
        scriptHash: desk.hashes.adaCap,
        data: spendingPeriodStateToData(state.ada),
      },
      { scriptHash: desk.hashes.feeCap, data: 0 },
      { scriptHash: desk.hashes.treasuryFee, data: 0 },
    ],
    depositors: [],
  };
}
