import { type Asset, mConStr0, metadata, output, type PartEntry, type PlutusScript, spend, type UTxO } from "@meshsdk/core";

import { collectionFeeOf } from "./collectionFee.js";
import { currencyConfigs, type Desk, type DeskState, deskDatum } from "./desk.js";
import { deskDepositParts, type DeskRefs } from "./deskParts.js";
import { ACCOUNT_FEE_ADA, accountFeeOf } from "./virtualAccount.js";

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

export type SweepRequest = Pick<DepositRequest, "desk" | "refs" | "walletUtxo" | "currentState"> & {
  /** The order's account: its script and what has arrived at its address. */
  script: PlutusScript;
  accountUtxos: UTxO[];
  order: string;
};

/**
 * Move what arrived at an order's account into the desk. It is a deposit whose
 * money comes from the account instead of the payer: the desk gets it less the
 * fee, and whoever sends this pays only the network fee. It records the order,
 * so the shop checks it like any other payment.
 */
export function buildSweepParts(req: SweepRequest): PartEntry[] {
  const main = req.desk.config.asset.policy + req.desk.config.asset.name;
  const held = new Map<string, bigint>();
  for (const u of req.accountUtxos) for (const a of u.output.amount) held.set(a.unit, (held.get(a.unit) ?? 0n) + BigInt(a.quantity));
  const money = held.get(main) ?? 0n;
  if (money <= 0n) throw new Error("nothing has arrived at this account");
  const fee = accountFeeOf(money);
  // Everything goes into the desk, except the fee and the ADA its output carries.
  const forFee = fee > 0n ? ACCOUNT_FEE_ADA : 0n;
  const deposit = [...held]
    .map(([unit, quantity]) => ({ unit, quantity: unit === main ? quantity - fee : unit === "lovelace" ? quantity - forFee : quantity }))
    .filter((a) => a.quantity > 0n)
    .map((a) => ({ unit: a.unit, quantity: a.quantity.toString() }));
  return [
    ...req.accountUtxos.map((utxo) => spend.plutus({ utxo, script: req.script, redeemer: { data: mConStr0([]) } })),
    ...deskDepositParts({ walletUtxo: req.walletUtxo, datum: deskDatum(req.desk, req.currentState), deposit, refs: req.refs }),
    ...(fee > 0n
      ? [output({ address: req.desk.config.treasuryAddress, value: [{ unit: "lovelace", quantity: ACCOUNT_FEE_ADA.toString() }, { unit: main, quantity: fee.toString() }] })]
      : []),
    metadata({ metadataLabel: DEPOSIT_LABEL, value: { id: req.order, ref: req.order } }),
  ];
}
