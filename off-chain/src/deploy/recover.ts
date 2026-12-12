import { type IFetcher, type ISubmitter, MeshTxBuilder, serializeNativeScript, type UTxO } from "@meshsdk/core";

import type { DeploymentRecord } from "./record.js";
import { storageAddress, storageScript } from "./selfServe.js";

// Taking back the storage deposit. A desk made from the app keeps its scripts at
// an address only its administrator can spend from. When the desk is no longer
// wanted, the administrator spends those outputs and the ADA comes back to them.
// The desk cannot pay anyone afterwards: its scripts are no longer on the network.

type Reader = { fetchAddressUTxOs(address: string): Promise<UTxO[]> };

/** The outputs that hold a desk's scripts, read from the chain. Throws if the desk keeps them out of reach. */
export async function storageOutputs(record: DeploymentRecord, provider: Reader): Promise<UTxO[]> {
  const holder = storageAddress(record.networkId, record.roles.admin.keyHash);
  if (record.roles.refHolder.address !== holder) {
    throw new Error("This desk's scripts are stored where the administrator cannot spend them, so the deposit cannot be taken back.");
  }
  const refs = [record.references.wallet, ...record.references.desk].map((r) => r.reference);
  const wanted = new Set(refs.map((r) => `${r.txHash}#${r.outputIndex}`));
  // What is unspent at the storage address right now, narrowed to this desk's own outputs.
  const found = (await provider.fetchAddressUTxOs(holder)).filter((u) => wanted.has(`${u.input.txHash}#${u.input.outputIndex}`));
  return found;
}

/** An unsigned transaction that returns the stored outputs' ADA to the administrator. */
export async function buildRecoverStorage(opts: {
  record: DeploymentRecord;
  provider: Reader & IFetcher & ISubmitter;
  admin: { address: string; utxos: UTxO[] };
}): Promise<{ tx: string; recovered: bigint; outputs: number }> {
  const { record, provider, admin } = opts;
  const outputs = await storageOutputs(record, provider);
  if (outputs.length === 0) throw new Error("The desk's stored scripts are already gone; there is nothing to take back.");
  const script = serializeNativeScript(storageScript(record.roles.admin.keyHash), undefined, record.networkId).scriptCbor as string;
  const builder = new MeshTxBuilder({ fetcher: provider, submitter: provider });
  for (const u of outputs) {
    builder.txIn(u.input.txHash, u.input.outputIndex, u.output.amount, u.output.address).txInScript(script);
  }
  builder.requiredSignerHash(record.roles.admin.keyHash).changeAddress(admin.address).selectUtxosFrom(admin.utxos);
  const tx = await builder.complete();
  const recovered = outputs.reduce((n, u) => n + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"), 0n);
  return { tx, recovered, outputs: outputs.length };
}
