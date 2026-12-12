// Pure payment checks, with no chain-library imports so the browser can load
// them on any page. `decodeTx.ts` turns a transaction's CBOR into a `DecodedTx`;
// everything here works on that decoded form.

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

export type PaymentContext = {
  walletAddress: string;
  treasuryAddress: string;
  /** Approver addresses; the fee payer's change legitimately returns to one of them. */
  payerAddresses?: string[];
  /** policy id + asset name, hex. */
  assetUnit: string;
  /** The desk's other currencies: a payment in one must not carry any of these to the supplier or treasury. */
  otherUnits?: string[];
  /** How token amounts read in messages; defaults to raw units. */
  format?: (units: bigint) => string;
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
  const f = ctx.format ?? String;

  if (reading.supplierPaid.length !== 1) {
    problems.push(`Expected one supplier payment, found ${reading.supplierPaid.length}.`);
  } else {
    const [paid] = reading.supplierPaid;
    if (paid.address !== inv.supplierAddress) problems.push("The supplier address differs from the invoice.");
    if (paid.amount !== inv.amount) problems.push(`The supplier would receive ${f(paid.amount)}, the invoice says ${f(inv.amount)}.`);
  }
  const expectedFee = (inv.amount * BigInt(inv.feeBps)) / 10_000n;
  if (reading.feePaid !== expectedFee) problems.push(`The Mensa fee is ${f(reading.feePaid)}, expected ${f(expectedFee)}.`);
  if (!d.receipt) problems.push("The transaction carries no invoice receipt.");
  else {
    if (d.receipt.hash.toLowerCase() !== inv.fileHash.toLowerCase()) problems.push("The receipt hash is not the invoice file's hash.");
    if (d.receipt.id !== inv.invoiceNumber) problems.push("The receipt invoice number differs from the invoice.");
  }
  const carried = d.outputs.filter((o) => o.address !== ctx.walletAddress && !ctx.payerAddresses?.includes(o.address));
  if (carried.some((o) => (ctx.otherUnits ?? []).some((u) => tokenOf(o, u) > 0n))) {
    problems.push("The transaction also moves another of the desk's currencies.");
  }
  if (reading.strangers.length > 0) problems.push(`${reading.strangers.length} output(s) go to addresses that are neither the supplier, the treasury nor the wallet.`);

  return { ok: problems.length === 0, problems, reading };
}
