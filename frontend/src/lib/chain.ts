import { builderProvider } from "./provider";

/** Build a payment from the deployment record. Loaded on demand: it pulls in the chain library. */
export async function buildFromRecord(input: {
  supplierAddress: string;
  amount: number;
  invoiceHash: string;
  invoiceId: string;
  signers: string[];
  payerAddress: string;
  windowMs: number;
}) {
  const { deployment } = await import("./deployment");
  if (!deployment) throw new Error("There is no deployment record in this build.");
  const [{ buildPayment }, provider] = await Promise.all([import("@mensa/deploy/build"), builderProvider()]);
  const utxos = await provider.fetchAddressUTxOs(input.payerAddress);
  if (utxos.length === 0) throw new Error("Your connected wallet has no funds on preprod to pay the network fee, or the chain provider could not be reached.");
  return buildPayment({
    record: deployment,
    provider: provider as never,
    supplierAddress: input.supplierAddress,
    amount: input.amount,
    invoiceHash: input.invoiceHash,
    invoiceId: input.invoiceId,
    signers: input.signers,
    payer: { address: input.payerAddress, utxos },
    windowMs: input.windowMs,
  });
}
