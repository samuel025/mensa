import { type Asset, metadata, output, type PartEntry, type UTxO } from "@meshsdk/core";

import { collectionFeeOf } from "./collectionFee.js";
import { currencyConfigs, type Desk, type DeskState, deskDatum } from "./desk.js";
import { deskDepositParts, type DeskRefs } from "./deskParts.js";

import { DEPOSIT_LABEL } from "./receipt.js";

export { DEPOSIT_LABEL };

/** ADA the fee output has to carry; the payer adds it. */
export const COLLECTION_OUTPUT_ADA = 1_200_000n;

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
  /**
   * ADA (lovelace) to add. Every payment leaves the wallet with ADA attached to
   * each output, so a desk needs topping up with it. With this set, `amount` may be 0.
   */
  lovelace?: bigint;
  /** The paying wallet's key hash. A desk's owner pays no collection fee. */
  signer?: string;
};

/**
 * A deposit into the desk's wallet: spend the wallet output with the library's
 * Deposit action and put it back with more in it. The datum, and so every rule and
 * spending counter, is carried over unchanged. Anyone's wallet can pay for it.
 */
export function buildDepositParts(req: DepositRequest): PartEntry[] {
  const lovelace = req.lovelace ?? 0n;
  if (req.amount < 0n || lovelace < 0n || req.amount + lovelace === 0n) throw new Error("the deposit must be more than zero");
  const units = currencyConfigs(req.desk.config).map((c) => c.asset.policy + c.asset.name);
  const unit = req.unit ?? units[0];
  if (!units.includes(unit)) throw new Error("this desk does not hold that currency");
  const deposit: Asset[] = [
    ...(req.amount > 0n ? [{ unit, quantity: req.amount.toString() }] : []),
    ...(lovelace > 0n ? [{ unit: "lovelace", quantity: lovelace.toString() }] : []),
  ];
  // With a collection fee, `amount` is what the payer sends: the desk gets it less the fee.
  const collection = req.desk.config.collection;
  const fee = collection ? collectionFeeOf(collection, req.amount, req.signer) : 0n;
  if (fee > 0n) {
    const index = deposit.findIndex((a) => a.unit === unit);
    deposit[index] = { unit, quantity: (req.amount - fee).toString() };
  }
  const isOwner = !!req.signer && !!collection?.owners.includes(req.signer);
  return [
    ...deskDepositParts({ walletUtxo: req.walletUtxo, datum: deskDatum(req.desk, req.currentState), deposit, refs: req.refs, signers: isOwner ? [req.signer!] : [] }),
    ...(fee > 0n
      ? [output({ address: req.desk.config.treasuryAddress, value: [{ unit: "lovelace", quantity: COLLECTION_OUTPUT_ADA.toString() }, { unit, quantity: fee.toString() }] })]
      : []),
    // ADA alone settles no request, so it carries no request label.
    ...(req.amount > 0n ? [metadata({ metadataLabel: DEPOSIT_LABEL, value: { id: req.requestId, ref: req.reference.slice(0, 60) } })] : []),
  ];
}
