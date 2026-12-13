import { currencyOf, money } from "./currency";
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
  /** Which currency; the desk's main one if omitted. */
  unit?: string;
  step?: (s: DepositStep) => void;
}): Promise<string> {
  const { wallet, amount, requestId, reference, step } = opts;
  const unit = currencyOf(opts.unit).unit;
  if (wallet.networkId !== 0) throw new Error("Switch your wallet to the Cardano preprod test network, then try again.");
  step?.("building");
  const live = await loadLiveDeskCached(true);
  if (!live) throw new Error("This page is not connected to a desk.");
  const [{ buildDeposit }, provider, mesh] = await Promise.all([import("@mensa/deploy/build"), builderProvider(), import("@meshsdk/core")]);
  const utxos = await provider.fetchAddressUTxOs(wallet.address);
  const held = utxos.flatMap((u) => u.output.amount).filter((a) => a.unit === unit).reduce((n, a) => n + BigInt(a.quantity), 0n);
  if (utxos.length === 0) throw new Error("Your wallet has no test ADA on preprod to pay the network fee.");
  if (held < amount) throw new Error(`Your wallet holds ${money(held, unit)} on preprod, and this is for ${money(amount, unit)}.`);
  const { tx } = await buildDeposit({ record: live.record, provider: provider as never, amount, unit, requestId, reference, payer: { address: wallet.address, utxos } });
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

/** ADA the desk's wallet output needs to keep for itself. */
export const DESK_ADA_KEPT = 4_000_000n;

/** Add ADA to the desk, which every payment spends a little of. */
export async function sendAda(opts: { wallet: Wallet; lovelace: bigint; step?: (s: DepositStep) => void }): Promise<string> {
  const { wallet, lovelace, step } = opts;
  if (wallet.networkId !== 0) throw new Error("Switch your wallet to the Cardano preprod test network, then try again.");
  step?.("building");
  const live = await loadLiveDeskCached(true);
  if (!live) throw new Error("This page is not connected to a desk.");
  const [{ buildDeposit }, provider, mesh] = await Promise.all([import("@mensa/deploy/build"), builderProvider(), import("@meshsdk/core")]);
  const utxos = await provider.fetchAddressUTxOs(wallet.address);
  if (utxos.length === 0) throw new Error("Your wallet has no test ADA on preprod.");
  const { tx } = await buildDeposit({ record: live.record, provider: provider as never, amount: 0n, lovelace, requestId: "", reference: "", payer: { address: wallet.address, utxos } });
  step?.("signing");
  const witness = await wallet.api.signTx(tx, true);
  const hash = await wallet.api.submitTx(await mesh.addWitnesses(tx, witness));
  step?.("submitted");
  return hash;
}

/** Move what arrived at an order's account into the desk. The connected wallet pays the network fee only. */
export async function collectAccount(opts: { wallet: Wallet; order: string; step?: (s: DepositStep) => void }): Promise<string> {
  const { wallet, order, step } = opts;
  if (wallet.networkId !== 0) throw new Error("Switch your wallet to the Cardano preprod test network, then try again.");
  step?.("building");
  const live = await loadLiveDeskCached(true);
  if (!live) throw new Error("This page is not connected to a desk.");
  const [{ buildSweep }, provider, mesh] = await Promise.all([import("@mensa/deploy/build"), builderProvider(), import("@meshsdk/core")]);
  const utxos = await provider.fetchAddressUTxOs(wallet.address);
  if (utxos.length === 0) throw new Error("Your wallet has no test ADA on preprod to pay the network fee.");
  const { tx } = await buildSweep({ record: live.record, provider: provider as never, order, payer: { address: wallet.address, utxos } });
  step?.("signing");
  const witness = await wallet.api.signTx(tx, true);
  const hash = await wallet.api.submitTx(await mesh.addWitnesses(tx, witness));
  step?.("submitted");
  return hash;
}
