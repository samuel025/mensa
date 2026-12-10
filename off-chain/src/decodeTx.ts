import { deserializeTx } from "@meshsdk/core-cst";

import { RECEIPT_LABEL } from "./payment.js";

// Reads an unsigned payment transaction back out of its CBOR. Approvers must
// see what they are about to sign decoded from the transaction itself, never
// from fields a backend or a requester tells them: the checks below compare
// the decoded transaction with the invoice, and any difference is a problem
// the UI shows before the sign button.

export type DecodedOutput = {
  address: string;
  lovelace: bigint;
  assets: { unit: string; quantity: bigint }[];
};

export type DecodedTx = {
  outputs: DecodedOutput[];
  feeLovelace: bigint;
  /** Key hashes the transaction requires signatures from. */
  requiredSigners: string[];
  /** The invoice receipt in the metadata, if any. */
  receipt: { hash: string; id: string } | null;
  /** Last slot the transaction is valid in, if bounded. */
  validUntilSlot: number | null;
};

export function decodeTx(txHex: string): DecodedTx {
  const tx = deserializeTx(txHex);
  const body = tx.body();

  const outputs: DecodedOutput[] = body.outputs().map((o) => {
    const value = o.amount();
    const assets: { unit: string; quantity: bigint }[] = [];
    for (const [unit, quantity] of value.multiasset() ?? []) {
      assets.push({ unit: String(unit), quantity });
    }
    return { address: o.address().toBech32(), lovelace: value.coin(), assets };
  });

  const requiredSigners = [...(body.requiredSigners()?.values() ?? [])].map((h) =>
    typeof h === "string" ? h : String(h.value()),
  );

  let receipt: DecodedTx["receipt"] = null;
  const metadata = tx.auxiliaryData()?.metadata()?.metadata();
  const wrapped = metadata?.get(BigInt(RECEIPT_LABEL)) as { toCore(): unknown } | undefined;
  const entry = wrapped?.toCore();
  // Duck-typed: a Map built in another JS realm fails `instanceof Map`.
  if (entry && typeof (entry as Map<unknown, unknown>).get === "function") {
    const m = entry as Map<unknown, unknown>;
    const hash = m.get("hash");
    const id = m.get("id");
    if (typeof hash === "string" && typeof id === "string") receipt = { hash, id };
  }

  const ttl = body.ttl();
  return {
    outputs,
    feeLovelace: BigInt(body.fee()),
    requiredSigners,
    receipt,
    validUntilSlot: ttl === undefined ? null : Number(ttl),
  };
}

export type PaymentContext = {
  walletAddress: string;
  treasuryAddress: string;
  /** Approver addresses; the fee payer's change legitimately returns to one of them. */
  payerAddresses?: string[];
  /** policy id + asset name, hex. */
  assetUnit: string;
};

export type InvoiceFacts = {
  supplierAddress: string;
  /** Token units owed to the supplier. */
  amount: bigint;
  fileHash: string;
  invoiceNumber: string;
  feeBps: number;
};

export type PaymentReading = {
  supplierPaid: { address: string; amount: bigint }[];
  feePaid: bigint;
  /** Token units that stay in the wallet. */
  walletKeeps: bigint;
  /** Outputs that are neither the wallet, the treasury, a payer's change nor a payee with the asset. */
  strangers: DecodedOutput[];
};

const tokenOf = (o: DecodedOutput, unit: string) =>
  o.assets.filter((a) => a.unit === unit).reduce((n, a) => n + a.quantity, 0n);

/** Sort a decoded transaction's outputs into supplier, treasury fee and wallet change. */
export function readPayment(d: DecodedTx, ctx: PaymentContext): PaymentReading {
  const supplierPaid: { address: string; amount: bigint }[] = [];
  let feePaid = 0n;
  let walletKeeps = 0n;
  const strangers: DecodedOutput[] = [];
  for (const o of d.outputs) {
    const q = tokenOf(o, ctx.assetUnit);
    if (o.address === ctx.walletAddress) walletKeeps += q;
    else if (o.address === ctx.treasuryAddress) feePaid += q;
    else if (q > 0n) supplierPaid.push({ address: o.address, amount: q });
    else if (ctx.payerAddresses?.includes(o.address)) continue; // the payer's own change
    else strangers.push(o);
  }
  return { supplierPaid, feePaid, walletKeeps, strangers };
}

export type CheckResult = { ok: boolean; problems: string[]; reading: PaymentReading };

/**
 * Compare the decoded transaction with the invoice the approver is looking at.
 * Every mismatch is a reason not to sign.
 */
export function checkAgainstInvoice(d: DecodedTx, ctx: PaymentContext, inv: InvoiceFacts): CheckResult {
  const reading = readPayment(d, ctx);
  const problems: string[] = [];

  if (reading.supplierPaid.length !== 1) {
    problems.push(`Expected one supplier payment, found ${reading.supplierPaid.length}.`);
  } else {
    const [paid] = reading.supplierPaid;
    if (paid.address !== inv.supplierAddress) problems.push("The supplier address differs from the invoice.");
    if (paid.amount !== inv.amount) problems.push(`The supplier amount is ${paid.amount}, the invoice says ${inv.amount}.`);
  }
  const expectedFee = (inv.amount * BigInt(inv.feeBps)) / 10_000n;
  if (reading.feePaid !== expectedFee) problems.push(`The Mensa fee is ${reading.feePaid}, expected ${expectedFee}.`);
  if (!d.receipt) problems.push("The transaction carries no invoice receipt.");
  else {
    if (d.receipt.hash.toLowerCase() !== inv.fileHash.toLowerCase()) problems.push("The receipt hash is not the invoice file's hash.");
    if (d.receipt.id !== inv.invoiceNumber) problems.push("The receipt invoice number differs from the invoice.");
  }
  if (reading.strangers.length > 0) problems.push(`${reading.strangers.length} output(s) go to addresses that are neither the supplier, the treasury nor the wallet.`);

  return { ok: problems.length === 0, problems, reading };
}
