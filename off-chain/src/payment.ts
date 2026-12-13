import { type WalletDatum } from "@contracts-library/meshjs";
import {
  type Asset,
  metadata,
  type PartEntry,
  type UTxO,
} from "@meshsdk/core";

import { nextAssetPeriodState } from "./assetPeriodLimit.js";
import { currencyConfigs, type Desk, deskDatum, type DeskState, tokenState } from "./desk.js";
import { type DeskRefs, deskSpendParts } from "./deskParts.js";
import { chargeFor, INITIAL_PLAN_STATE } from "./planFee.js";
import { BATCH_LINE_LOVELACE, MAX_BATCH_LINES, totalOf } from "./batch.js";

import { RECEIPT_LABEL } from "./receipt.js";

export { RECEIPT_LABEL };

/** ADA that travels with each token output so it meets the min-UTxO rule. */
export const OUTPUT_ADA = 2_000_000n;

export type PaymentRequest = {
  desk: Desk;
  refs: DeskRefs;
  walletUtxo: UTxO;
  settingsUtxo: UTxO;
  /** The desk state held in the wallet UTxO's datum right now. */
  currentState: DeskState;
  supplierAddress: string;
  /** Token units paid to the supplier (the fee is added on top). */
  amount: number;
  /**
   * A batch: several suppliers paid by this one transaction, under one receipt.
   * When given, `amount` must be their total and `supplierAddress` is not used.
   */
  lines?: { supplierAddress: string; amount: number | string }[];
  /** Which of the desk's currencies to pay in, as policy id + asset name; the main one if omitted. */
  unit?: string;
  /** Fee in basis points, taken on top of `amount` (50 = 0.5%). */
  feeBps: number;
  /** SHA-256 of the invoice file, 64 hex characters. */
  invoiceHash: string;
  invoiceId: string;
  /** Member key hashes that sign; at least the Settings threshold. */
  signers: string[];
  /** Validity start in POSIX ms; the end is `validFrom + windowMs`. */
  validFrom: number;
  windowMs: number;
};

/** fee = floor(amount * bps / 10000). */
export function feeFor(amount: number, feeBps: number): number {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new Error("amount must be a non-negative integer of token units");
  }
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 10_000) {
    throw new Error("feeBps must be an integer between 0 and 10000");
  }
  return Math.floor((amount * feeBps) / 10_000);
}

function minus(amount: Asset[], sub: Asset[]): Asset[] {
  return amount
    .map((a) => ({
      unit: a.unit,
      quantity: (
        BigInt(a.quantity) -
        BigInt(sub.find((s) => s.unit === a.unit)?.quantity ?? "0")
      ).toString(),
    }))
    .filter((a) => BigInt(a.quantity) > 0n);
}

/**
 * The parts of a payment: the supplier output, a second output with the fee to
 * the treasury, the wallet continuation with the advanced period states, and a
 * metadata entry carrying the invoice hash. The caller builds, signs and
 * submits them.
 */
export function buildPaymentParts(req: PaymentRequest): {
  parts: PartEntry[];
  nextState: DeskState;
  datum: WalletDatum;
  fee: number;
  /** The part of `fee` that is the monthly charge; 0 when none is due. */
  charge: number;
} {
  const { desk } = req;
  const monthly = desk.config.monthly;
  const due = monthly ? chargeFor(monthly, req.currentState.plan ?? INITIAL_PLAN_STATE, req.validFrom, req.validFrom + req.windowMs) : null;
  const charge = due?.charge ?? 0;
  const fee = feeFor(req.amount, req.feeBps) + charge;
  const currencies = currencyConfigs(desk.config);
  const unit = req.unit ?? currencies[0].asset.policy + currencies[0].asset.name;
  const paid = currencies.findIndex((c) => c.asset.policy + c.asset.name === unit);
  if (paid < 0) throw new Error("this desk does not hold that currency");
  const total = req.amount + fee;
  const lines = req.lines;
  if (lines) {
    if (lines.length < 1 || lines.length > MAX_BATCH_LINES) throw new Error(`a batch holds 1 to ${MAX_BATCH_LINES} payments`);
    if (!lines.every((l) => Number.isSafeInteger(Number(l.amount)) && Number(l.amount) > 0)) throw new Error("every amount in a batch must be a positive integer of token units");
    if (totalOf(lines) !== BigInt(req.amount)) throw new Error("the batch total does not match its lines");
  }
  // Every cap runs on every spend, so every state moves to the current period; only the paid one grows.
  const capAfter = (i: number) => nextAssetPeriodState(tokenState(req.currentState, i), req.validFrom, currencies[i].tokenCap.interval, i === paid ? total : 0);

  const lineAda = lines ? BATCH_LINE_LOVELACE : OUTPUT_ADA;
  const supplierPayouts = (lines ?? [{ supplierAddress: req.supplierAddress, amount: req.amount }]).map((l) => ({
    address: l.supplierAddress,
    amount: [
      { unit, quantity: String(l.amount) },
      { unit: "lovelace", quantity: lineAda.toString() },
    ] as Asset[],
  }));
  const feePayout: Asset[] = [
    { unit, quantity: String(fee) },
    { unit: "lovelace", quantity: OUTPUT_ADA.toString() },
  ];
  // Drop a zero-quantity token entry (a 0% fee) so the output stays valid.
  const nonZero = (a: Asset[]) => a.filter((x) => BigInt(x.quantity) > 0n);

  const nextState: DeskState = {
    token: capAfter(0),
    ...(currencies.length > 1 ? { more: currencies.slice(1).map((_, i) => capAfter(i + 1)) } : {}),
    ...(due ? { plan: due.next } : {}),
    ada: nextAssetPeriodState(
      req.currentState.ada,
      req.validFrom,
      desk.config.adaCap.interval,
      Number(OUTPUT_ADA) + Number(lineAda) * supplierPayouts.length,
    ),
  };
  const datum = deskDatum(desk, nextState);

  const change = [...supplierPayouts.map((p) => p.amount), feePayout].reduce(minus, req.walletUtxo.output.amount);

  const parts: PartEntry[] = [
    deskSpendParts({
      walletUtxo: req.walletUtxo,
      settingsUtxo: req.settingsUtxo,
      datum,
      payouts: [
        ...supplierPayouts.map((p) => ({ address: p.address, amount: nonZero(p.amount) })),
        { address: desk.config.treasuryAddress, amount: nonZero(feePayout) },
      ],
      changeAmount: change,
      signers: req.signers,
      refs: req.refs,
      validFrom: req.validFrom,
      validUntil: req.validFrom + req.windowMs,
    }),
    metadata({
      metadataLabel: RECEIPT_LABEL,
      value: { hash: req.invoiceHash, id: req.invoiceId },
    }),
  ];
  return { parts, nextState, datum, fee, charge };
}
