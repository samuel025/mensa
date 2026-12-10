import { deserializeDatum, type PartEntry, TxBuilder, type UTxO } from "@meshsdk/core";

import type { Desk, DeskState } from "../desk.js";
import { buildPaymentParts } from "../payment.js";
import { currentWalletUtxo, settingsUtxo } from "./chain.js";
import { type DeploymentRecord, loadDeployment } from "./record.js";

// Builds a desk payment from the deployment record and a chain provider, for
// the browser app and the command line alike. Nothing here touches the file
// system or a key: the payer is whoever's address and UTxOs are passed in.

type Reader = Parameters<typeof currentWalletUtxo>[0];
type Plutus = { fields?: Plutus[]; int?: number | bigint | string; bytes?: string; map?: { k: Plutus; v: Plutus }[] };

/** Read the two period states out of the wallet UTxO's inline datum. */
export function readDeskState(desk: Desk, walletUtxo: UTxO): DeskState {
  const raw = walletUtxo.output.plutusData;
  if (!raw) throw new Error("the wallet UTxO carries no inline datum");
  const spenders = (deserializeDatum(raw) as Plutus).fields?.[0]?.map;
  if (!spenders) throw new Error("the wallet datum has an unexpected shape");
  const stateOf = (hash: string) => {
    const fields = spenders.find((e) => e.k.bytes === hash)?.v.fields;
    if (!fields || fields.length < 2) throw new Error(`the wallet datum has no period state for script ${hash}`);
    return { period: Number(fields[0].int), accSpend: Number(fields[1].int) };
  };
  return { token: stateOf(desk.hashes.tokenCap), ada: stateOf(desk.hashes.adaCap) };
}

export type BuildPaymentInput = {
  record: DeploymentRecord;
  provider: Reader & ConstructorParameters<typeof TxBuilder>[0]["provider"];
  supplierAddress: string;
  /** Token units (6 decimals) paid to the supplier; the fee is added on top. */
  amount: number;
  invoiceHash: string;
  invoiceId: string;
  /** Key hashes that will sign; at least the Settings threshold. */
  signers: string[];
  payer: { address: string; utxos: UTxO[] };
  /** How long approvers have to sign, in ms. */
  windowMs: number;
  now?: number;
};

export type BuiltPayment = {
  tx: string;
  fee: number;
  nextState: DeskState;
  /** POSIX ms after which the transaction is no longer valid. */
  validUntil: number;
};

/** How far back the validity window starts: slack for clock skew and a lagging indexer. */
export const VALID_FROM_SLACK_MS = 5 * 60_000;

export async function buildPayment(input: BuildPaymentInput): Promise<BuiltPayment> {
  const { record, provider } = input;
  if (record.network !== "preprod") throw new Error("in-app building supports the preprod deployment only");
  const loaded = loadDeployment(record);
  const walletUtxo = await currentWalletUtxo(provider, record);
  const validFrom = (input.now ?? Date.now()) - VALID_FROM_SLACK_MS;
  const built = buildPaymentParts({
    desk: loaded.desk,
    refs: loaded.refs,
    walletUtxo,
    settingsUtxo: await settingsUtxo(provider, record),
    currentState: readDeskState(loaded.desk, walletUtxo),
    supplierAddress: input.supplierAddress,
    amount: input.amount,
    feeBps: record.desk.config.feeBps,
    invoiceHash: input.invoiceHash,
    invoiceId: input.invoiceId,
    signers: input.signers,
    validFrom,
    windowMs: input.windowMs + VALID_FROM_SLACK_MS,
  });
  const { tx } = await new TxBuilder({ network: "preprod", provider }).build(built.parts as PartEntry[], {
    payer: { changeAddress: input.payer.address, utxos: input.payer.utxos },
  });
  return { tx, fee: built.fee, nextState: built.nextState, validUntil: validFrom + input.windowMs + VALID_FROM_SLACK_MS };
}
