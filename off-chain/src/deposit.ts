import { type Asset, metadata, type PartEntry, type UTxO } from "@meshsdk/core";

import { currencyConfigs, type Desk, type DeskState, deskDatum } from "./desk.js";
import { deskDepositParts, type DeskRefs } from "./deskParts.js";

import { DEPOSIT_LABEL } from "./receipt.js";

export { DEPOSIT_LABEL };

export type DepositRequest = {
  desk: Desk;
  refs: DeskRefs;
  walletUtxo: UTxO;
  /** The period states as they stand in the wallet datum; a deposit leaves them untouched. */
  currentState: DeskState;
  /** Payment-token units (smallest unit) to add. */
  amount: bigint;
  /** Which of the desk's currencies; the main one if omitted. */
  unit?: string;
  /** The payment request this settles, and the invoice number shown to people. */
  requestId: string;
  reference: string;
};

/**
 * A deposit into the desk's wallet: spend the wallet output with the library's
 * Deposit action and put it back with more in it. The datum, and so every rule and
 * spending counter, is carried over unchanged. Anyone's wallet can pay for it.
 */
export function buildDepositParts(req: DepositRequest): PartEntry[] {
  if (req.amount <= 0n) throw new Error("the deposit must be more than zero");
  const units = currencyConfigs(req.desk.config).map((c) => c.asset.policy + c.asset.name);
  const unit = req.unit ?? units[0];
  if (!units.includes(unit)) throw new Error("this desk does not hold that currency");
  const deposit: Asset[] = [{ unit, quantity: req.amount.toString() }];
  return [
    ...deskDepositParts({ walletUtxo: req.walletUtxo, datum: deskDatum(req.desk, req.currentState), deposit, refs: req.refs }),
    metadata({ metadataLabel: DEPOSIT_LABEL, value: { id: req.requestId, ref: req.reference.slice(0, 60) } }),
  ];
}
