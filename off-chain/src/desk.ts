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
import { type CollectionFee, collectionFeeScript } from "./collectionFee.js";
import { credentialOf, treasuryFeeScript } from "./treasuryFee.js";
import { INITIAL_PLAN_STATE, type MonthlyCharge, planFeeScript, type PlanState, planStateToData } from "./planFee.js";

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
  /** The main stablecoin the wallet may move. */
  asset: { policy: string; name: string };
  /** Per-period cap on that stablecoin, in token units. */
  tokenCap: { interval: number; maxSpend: number; previous?: string };
  /**
   * Further stablecoins the same wallet may move, each with its own cap and its
   * own fee rule. Absent for a single-currency desk, whose scripts are then
   * exactly what they were before this field existed.
   */
  moreCurrencies?: CurrencyConfig[];
  /** Per-period cap on ADA leaving the wallet, in lovelace. */
  adaCap: { interval: number; maxSpend: number };
  /** Highest transaction fee (lovelace) a spend may pay. */
  maxFee: number;
  /** Treasury fee in basis points of the amount paid out; enforced on chain. */
  feeBps: number;
  /**
   * The Business plan's charge. When set, the fee rule is `plan_fee` in place of
   * `treasury_fee`. Single-currency desks only.
   */
  monthly?: MonthlyCharge;
  /** The fee on money coming in (`collection_fee`, under the wallet's `depositors`). Absent on older desks. */
  collection?: CollectionFee;
};

export type CurrencyConfig = {
  asset: { policy: string; name: string };
  tokenCap: { interval: number; maxSpend: number; previous?: string };
};

/** The main currency plus one more: what has been measured to fit in one transaction. */
export const MAX_CURRENCIES = 2;

/** Every currency of a desk, the main one first. */
export function currencyConfigs(config: DeskConfig): CurrencyConfig[] {
  return [{ asset: config.asset, tokenCap: config.tokenCap }, ...(config.moreCurrencies ?? [])];
}

/** The keys under which the `index`th currency's two rules appear in `Desk.hashes`. */
export function currencyRuleKeys(index: number): { tokenCap: string; treasuryFee: string } {
  const n = index === 0 ? "" : String(index + 1);
  return { tokenCap: `tokenCap${n}`, treasuryFee: `treasuryFee${n}` };
}

export type DeskState = {
  token: AssetPeriodState;
  ada: AssetPeriodState;
  /** States of the further currencies' caps, in the order of `moreCurrencies`. */
  more?: AssetPeriodState[];
  /** Until when the monthly charge is paid; desks with `config.monthly` only. */
  plan?: PlanState;
};

/** The key under which the `index`th currency's collection rule appears in `Desk.hashes`. */
export const collectionRuleKey = (index: number): string => `collectionFee${index === 0 ? "" : index + 1}`;

/** The token cap state of the `index`th currency. */
export function tokenState(state: DeskState, index: number): AssetPeriodState {
  return index === 0 ? state.token : (state.more?.[index - 1] ?? INITIAL_ASSET_PERIOD_STATE);
}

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
  /** The cap and fee rules of each further currency. */
  more: { tokenCap: PlutusScript; treasuryFee: PlutusScript }[];
  /** The wallet's deposit rules, one per currency; empty on a desk with no collection fee. */
  depositors: PlutusScript[];
  /** Every delegated script, in a stable order: the spender rules, then the deposit rules. */
  all: PlutusScript[];
  /** One entry per script; further currencies add `tokenCap2`, `treasuryFee2`. */
  hashes: {
    recipients: string;
    assets: string;
    tokenCap: string;
    adaCap: string;
    feeCap: string;
    treasuryFee: string;
    [furtherCurrencyRule: string]: string;
  };
};

const hashOf = (s: PlutusScript) => resolveScriptHash(s.code, s.version);

/** Build the delegated scripts for a desk: six, plus two per further currency. Pure: no chain access. */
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
  const currencies = currencyConfigs(config);
  if (currencies.length > MAX_CURRENCIES) throw new Error(`a desk holds at most ${MAX_CURRENCIES} currencies`);
  if (new Set(currencies.map((c) => c.asset.policy + c.asset.name)).size !== currencies.length) throw new Error("a currency is listed twice");
  // Grouped by policy and sorted: the ledger's own order, so the same currencies always give the same script.
  const byPolicy = new Map<string, string[]>();
  for (const { asset } of currencies) byPolicy.set(asset.policy, [...(byPolicy.get(asset.policy) ?? []), asset.name]);
  const allowedAssets: AssetList = [...byPolicy.keys()].sort().map((p) => [p, byPolicy.get(p)!.sort()]);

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
  const feeRule = {
    walletHash: config.walletHash,
    walletTokenName: config.walletTokenName,
    assetPolicy: config.asset.policy,
    assetName: config.asset.name,
    feeBps: config.feeBps,
  };
  if (config.monthly && currencies.length > 1) throw new Error("a desk with a monthly charge holds one currency");
  const treasuryFee = config.monthly
    ? planFeeScript({ ...feeRule, treasury: credentialOf(config.treasuryAddress), monthly: config.monthly })
    : treasuryFeeScript({ ...feeRule, treasuryAddress: config.treasuryAddress });

  const more = currencies.slice(1).map((c) => ({
    tokenCap: assetSpendingPeriodLimitScript({
      walletHash: config.walletHash,
      walletTokenName: config.walletTokenName,
      assetPolicy: c.asset.policy,
      assetName: c.asset.name,
      interval: c.tokenCap.interval,
      maxSpend: c.tokenCap.maxSpend,
      previous: c.tokenCap.previous,
    }),
    treasuryFee: treasuryFeeScript({
      walletHash: config.walletHash,
      walletTokenName: config.walletTokenName,
      treasuryAddress: config.treasuryAddress,
      assetPolicy: c.asset.policy,
      assetName: c.asset.name,
      feeBps: config.feeBps,
    }),
  }));

  const depositors = config.collection
    ? currencies.map((c) =>
        collectionFeeScript({
          ...config.collection!,
          walletHash: config.walletHash,
          walletTokenName: config.walletTokenName,
          treasuryAddress: config.treasuryAddress,
          assetPolicy: c.asset.policy,
          assetName: c.asset.name,
        }),
      )
    : [];

  const hashes: Desk["hashes"] = {
    recipients: hashOf(recipients),
    assets: hashOf(assets),
    tokenCap: hashOf(tokenCap),
    adaCap: hashOf(adaCap),
    feeCap: hashOf(feeCap),
    treasuryFee: hashOf(treasuryFee),
  };
  more.forEach((m, i) => {
    const keys = currencyRuleKeys(i + 1);
    hashes[keys.tokenCap] = hashOf(m.tokenCap);
    hashes[keys.treasuryFee] = hashOf(m.treasuryFee);
  });
  depositors.forEach((d, i) => {
    hashes[collectionRuleKey(i)] = hashOf(d);
  });

  return {
    config,
    scripts: { recipients, assets, tokenCap, adaCap, feeCap, treasuryFee },
    more,
    depositors,
    all: [recipients, assets, tokenCap, adaCap, feeCap, treasuryFee, ...more.flatMap((m) => [m.tokenCap, m.treasuryFee]), ...depositors],
    hashes,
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
      { scriptHash: desk.hashes.treasuryFee, data: desk.config.monthly ? planStateToData(state.plan ?? INITIAL_PLAN_STATE) : 0 },
      ...desk.more.flatMap((_, i) => {
        const keys = currencyRuleKeys(i + 1);
        return [
          { scriptHash: desk.hashes[keys.tokenCap], data: assetPeriodStateToData(tokenState(state, i + 1)) },
          { scriptHash: desk.hashes[keys.treasuryFee], data: 0 },
        ];
      }),
    ],
    depositors: desk.depositors.map((d) => ({ scriptHash: hashOf(d), data: 0 })),
  };
}
