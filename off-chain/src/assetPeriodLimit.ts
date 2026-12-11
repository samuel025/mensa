import {
  applyParamsToScript,
  mConStr0,
  mConStr1,
  type PlutusScript,
  resolveScriptHash,
} from "@meshsdk/core";
import { spendingPeriodStateToData } from "@contracts-library/meshjs";

import { bundledBlueprint } from "./blueprint.generated.js";

// Off-chain bindings for the `asset_spending_period_limit` delegated script:
// a per-period cap on one native asset (USDCx, USDM, ...) leaving a Smart
// Wallet. The state shape {period, accSpend} is the library's
// `SpendingPeriodState`, so its encoder is reused as is.

const VALIDATOR_TITLE =
  "asset_spending_period_limit.asset_spending_period_limit.withdraw";

export type AssetPeriodLimitParams = {
  /** Script hash of the Smart Wallet (its NFT policy id). */
  walletHash: string;
  /** Asset name (hex) of the wallet's identifying NFT. */
  walletTokenName: string;
  /** Policy id (hex) of the capped asset. */
  assetPolicy: string;
  /** Asset name (hex) of the capped asset. */
  assetName: string;
  /** Period length in POSIX ms; periods are fixed multiples of this. */
  interval: number;
  /** Token units that may leave the wallet per period. */
  maxSpend: number;
  /**
   * The cap script this one replaces. When set, the new script may only be added
   * with exactly that script's current spending count, so a change of limit keeps
   * what was already spent in the period. When absent it starts from nothing spent.
   */
  previous?: string;
};

export type AssetPeriodState = { period: number; accSpend: number };

/** The state a wallet must hold when this script is first added. */
export const INITIAL_ASSET_PERIOD_STATE: AssetPeriodState = {
  period: 0,
  accSpend: 0,
};

/** Compiled, unparameterised code of the validator from the bundled blueprint. */
function compiledCode(): string {
  const entry = bundledBlueprint?.validators.find(
    (v) => v.title === VALIDATOR_TITLE,
  );
  if (!entry) {
    throw new Error(
      `Validator ${VALIDATOR_TITLE} not found in the bundled blueprint; run \`just build\` first.`,
    );
  }
  return entry.compiledCode;
}

/** The parameterised withdraw-zero script for one wallet and one asset. */
export function assetSpendingPeriodLimitScript(
  params: AssetPeriodLimitParams,
): PlutusScript {
  if (!Number.isSafeInteger(params.interval) || params.interval <= 0) {
    throw new Error("interval must be a positive integer number of ms");
  }
  if (!Number.isSafeInteger(params.maxSpend) || params.maxSpend < 0) {
    throw new Error("maxSpend must be a non-negative integer");
  }
  const code = applyParamsToScript(
    compiledCode(),
    [
      mConStr1([params.walletHash]), // Credential: Script(hash)
      params.walletTokenName,
      params.assetPolicy,
      params.assetName,
      params.interval,
      params.maxSpend,
      params.previous ? mConStr0([params.previous]) : mConStr1([]), // Option<ScriptHash>
    ],
    "Mesh",
  ) as string;
  return { code, version: "V3" };
}

export function assetSpendingPeriodLimitHash(script: PlutusScript): string {
  return resolveScriptHash(script.code, script.version);
}

/** Wallet-datum `data` for this script's state. */
export function assetPeriodStateToData(state: AssetPeriodState) {
  return spendingPeriodStateToData(state);
}

/** End of the `[start, end)` period containing `timeMs`. */
export function periodEnd(timeMs: number, interval: number): number {
  return (Math.floor(timeMs / interval) + 1) * interval;
}

/** The next state after spending `amount` at `timeMs`, mirroring the validator. */
export function nextAssetPeriodState(
  current: AssetPeriodState,
  timeMs: number,
  interval: number,
  amount: number,
): AssetPeriodState {
  const period = periodEnd(timeMs, interval);
  if (period < current.period) {
    throw new Error("validity range is before the current period");
  }
  const accSpend =
    period === current.period ? current.accSpend + amount : amount;
  return { period, accSpend };
}

