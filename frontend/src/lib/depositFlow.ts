import { config } from "../config";
import { units } from "./format";
import { loadLiveDeskCached } from "./liveDesk";
import { builderProvider } from "./provider";
import type { Wallet } from "./wallet";

export type DepositStep = "building" | "signing" | "submitted";

/**
 * Pay `amount` (smallest unit) of the payment token into the desk from the connected
 * wallet: build the deposit, have the wallet sign it, submit it. Returns the
 * transaction id. Anyone's wallet can do this; no key of the desk is involved.
 */
export async function sendDeposit(opts: {
  wallet: Wallet;
  amount: bigint;
  requestId: string;
  reference: string;
  step?: (s: DepositStep) => void;
}): Promise<string> {
  const { wallet, amount, requestId, reference, step } = opts;
  if (wallet.networkId !== 0) throw new Error("Switch your wallet to the Cardano preprod test network, then try again.");
  step?.("building");
  const live = await loadLiveDeskCached(true);
  if (!live) throw new Error("This page is not connected to a desk.");
  const [{ buildDeposit }, provider, mesh] = await Promise.all([import("@mensa/deploy/build"), builderProvider(), import("@meshsdk/core")]);
  const utxos = await provider.fetchAddressUTxOs(wallet.address);
  const held = utxos.flatMap((u) => u.output.amount).filter((a) => a.unit === config.assetUnit).reduce((n, a) => n + BigInt(a.quantity), 0n);
  if (utxos.length === 0) throw new Error("Your wallet has no test ADA on preprod to pay the network fee.");
  if (held < amount) throw new Error(`Your wallet holds ${units(held)} USDCx on preprod, and this is for ${units(amount)}.`);
  const { tx } = await buildDeposit({ record: live.record, provider: provider as never, amount, requestId, reference, payer: { address: wallet.address, utxos } });
  step?.("signing");
  const witness = await wallet.api.signTx(tx, true);
  const hash = await wallet.api.submitTx(await mesh.addWitnesses(tx, witness));
  step?.("submitted");
  return hash;
}

/** A person-readable reason for a failed deposit. */
export function depositError(e: unknown, friendly: (e: unknown) => string): string {
  const m = e instanceof Error ? e.message : "";
  return /UTxO|spent|BadInputs|conflict/i.test(m) ? "The desk was busy with another payment at that moment. Please try again." : friendly(e);
}
