import { builderProvider } from "./provider";

/** Build a payment from the deployment record. Loaded on demand: it pulls in the chain library. */
export async function buildFromRecord(input: {
  supplierAddress: string;
  amount: number;
  /** Which of the desk's currencies; blank for the main one. */
  unit?: string;
  /** A batch payment; `amount` is then the total of the lines. */
  lines?: { supplierAddress: string; amount: string }[] | null;
  invoiceHash: string;
  invoiceId: string;
  signers: string[];
  payerAddress: string;
  windowMs: number;
}) {
  const { loadLiveDesk } = await import("./liveDesk");
  const live = await loadLiveDesk();
  if (!live) throw new Error("There is no deployment record in this build.");
  if (!live.verified) {
    throw new Error("The desk's supplier rule on chain does not match any known supplier list. If the list was just changed, finish that change on the Suppliers page first.");
  }
  const [{ buildPayment }, provider] = await Promise.all([import("@mensa/deploy/build"), builderProvider()]);
  const utxos = await provider.fetchAddressUTxOs(input.payerAddress);
  if (utxos.length === 0) throw new Error("Your connected wallet has no funds on preprod to pay the network fee, or the chain provider could not be reached.");
  return buildPayment({
    record: live.record,
    provider: provider as never,
    supplierAddress: input.supplierAddress,
    amount: input.amount,
    unit: input.unit || undefined,
    lines: input.lines ?? undefined,
    invoiceHash: input.invoiceHash,
    invoiceId: input.invoiceId,
    signers: input.signers,
    payer: { address: input.payerAddress, utxos },
    windowMs: input.windowMs,
  });
}
