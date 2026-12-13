import { applyParamsToScript, mConStr0, mConStr1, type PlutusScript } from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.generated.js";

// Off-chain bindings for the `plan_fee` delegated script, the fee rule of a
// Business desk: `feeBps` of every payment, plus `fee` with the first payment
// of each period. The wallet datum records until when that charge is paid.

const VALIDATOR_TITLE = "plan_fee.plan_fee.withdraw";

/** A charge made with the first payment of each period. */
export type MonthlyCharge = { fee: number; periodMs: number };

export type PlanState = { paidUntil: number };

export const INITIAL_PLAN_STATE: PlanState = { paidUntil: 0 };

export { BUSINESS_PLAN } from "./plan.js";

/** Written this far short of a whole period, to stay under the chain's own rounding of the start time. */
const ROUNDING_MARGIN_MS = 60_000;

export type PlanFeeParams = {
  walletHash: string;
  walletTokenName: string;
  assetPolicy: string;
  assetName: string;
  feeBps: number;
  monthly: MonthlyCharge;
  /** The payment credential of the treasury as an Aiken `Credential`. */
  treasury: ReturnType<typeof mConStr0> | ReturnType<typeof mConStr1>;
};

export function planFeeScript(params: PlanFeeParams): PlutusScript {
  if (!Number.isInteger(params.feeBps) || params.feeBps <= 0 || params.feeBps >= 10_000) {
    throw new Error("feeBps must be an integer between 1 and 9999");
  }
  const { fee, periodMs } = params.monthly;
  if (!Number.isSafeInteger(fee) || fee <= 0) throw new Error("the monthly charge must be a positive integer of token units");
  if (!Number.isSafeInteger(periodMs) || periodMs <= 2 * ROUNDING_MARGIN_MS) throw new Error("the charge period is too short");
  const entry = bundledBlueprint?.validators.find((v) => v.title === VALIDATOR_TITLE);
  if (!entry) throw new Error(`Validator ${VALIDATOR_TITLE} not found in the bundled blueprint; run \`just build\` first.`);
  const code = applyParamsToScript(
    entry.compiledCode,
    [mConStr1([params.walletHash]), params.walletTokenName, params.treasury, params.assetPolicy, params.assetName, params.feeBps, fee, periodMs],
    "Mesh",
  ) as string;
  return { code, version: "V3" };
}

export function planStateToData(state: PlanState) {
  return mConStr0([state.paidUntil]);
}

/**
 * The monthly charge a payment owes, and the state it leaves behind. Mirrors the
 * validator: nothing is owed only when the whole validity range, up to
 * `validUntil`, falls within the period already paid for.
 */
export function chargeFor(monthly: MonthlyCharge, state: PlanState, validFrom: number, validUntil: number): { charge: number; next: PlanState } {
  if (Math.floor(validUntil / 1000) * 1000 <= state.paidUntil) return { charge: 0, next: state };
  return { charge: monthly.fee, next: { paidUntil: validFrom + monthly.periodMs - ROUNDING_MARGIN_MS } };
}
