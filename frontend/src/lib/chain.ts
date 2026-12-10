// A chain reader for the in-app builder. Koios would need no key on preprod, but
// it leaves the CORS header off its real responses, so a page cannot read it.
// The Mensa backend forwards the read endpoints (off-chain/src/server/chainProxy.ts).
import { config } from "../config";

export async function chainProvider() {
  const { KoiosProvider } = await import("@meshsdk/core");
  const koios = new KoiosProvider(`${config.apiUrl}/api/chain`);
  // Built from a URL, Mesh sends "Authorization: Bearer undefined", which Koios answers with 403.
  const http = (koios as unknown as { _axiosInstance: { interceptors: { request: { use(f: (c: { headers: { delete(k: string): void } }) => unknown): void } } } })._axiosInstance;
  http.interceptors.request.use((c) => {
    c.headers.delete("Authorization");
    return c;
  });
  return koios;
}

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
  const [{ buildPayment }, provider] = await Promise.all([import("@mensa/deploy/build"), chainProvider()]);
  const utxos = await provider.fetchAddressUTxOs(input.payerAddress);
  if (utxos.length === 0) throw new Error("Your connected wallet has no funds on preprod to pay the network fee.");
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
