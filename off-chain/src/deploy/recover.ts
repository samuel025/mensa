import { recoveryProblems } from "../adminCheck.js";
import { type Admin, adminScriptCbor, type AdminSigning } from "../adminPolicy.js";
import { type IFetcher, type ISubmitter, MeshTxBuilder, type UTxO } from "@meshsdk/core";

import { type DeploymentRecord, symbolOf } from "./record.js";
import { storageAddress } from "./selfServe.js";

// Taking back the storage deposit. A desk made from the app keeps its scripts at
// an address only its administrator can spend from. When the desk is no longer
// wanted, the administrator spends those outputs and the ADA comes back to them.
// The desk cannot pay anyone afterwards: its scripts are no longer on the network.

type Reader = {
  fetchAddressUTxOs(address: string): Promise<UTxO[]>;
  /** A raw lookup on the provider, used to ask how much of a token still exists. */
  get?(url: string): Promise<unknown>;
};

/**
 * True only when the network's record of mints and burns shows the wallet's
 * marker destroyed, which is what closing a desk does. A lookup that fails or
 * answers nothing is not a yes. The history is used, not a supply figure: the
 * public service refreshes supply figures minutes late.
 */
export async function deskClosed(record: DeploymentRecord, provider: Reader): Promise<boolean> {
  const { hash, tokenName } = record.wallet;
  const ask = async (url: string): Promise<unknown> => {
    try {
      return await provider.get?.(url);
    } catch {
      return undefined;
    }
  };
  const burned = (events: unknown[]) => {
    const amounts = events.map((e) => Number((e as { quantity?: unknown }).quantity));
    return amounts.length > 0 && amounts.reduce((a, b) => a + b, 0) === 0;
  };
  const koios = await ask(`asset_history?_asset_policy=${hash}&_asset_name=${tokenName}`);
  if (Array.isArray(koios)) return burned(koios.flatMap((a) => (a as { minting_txs?: unknown[] }).minting_txs ?? []));
  // A Blockfrost-compatible service states the supply; the devnet's indexer only lists the events.
  const one = await ask(`assets/${hash}${tokenName}`);
  if (one) return (one as { quantity?: unknown }).quantity === "0";
  const events = await ask(`assets/${hash}${tokenName}/history`);
  return Array.isArray(events) && burned(events);
}

/** The outputs that hold a desk's scripts, read from the chain. Throws if the desk keeps them out of reach. */
export async function storageOutputs(record: DeploymentRecord, provider: Reader): Promise<UTxO[]> {
  const holder = storageAddress(record.networkId, record.roles.admin);
  if (record.roles.refHolder.address !== holder) {
    throw new Error("This desk's scripts are stored where the administrator cannot spend them, so the deposit cannot be taken back.");
  }
  const refs = [record.references.wallet, ...record.references.desk].map((r) => r.reference);
  const wanted = new Set(refs.map((r) => `${r.txHash}#${r.outputIndex}`));
  // What is unspent at the storage address right now, narrowed to this desk's own outputs.
  const found = (await provider.fetchAddressUTxOs(holder)).filter((u) => wanted.has(`${u.input.txHash}#${u.input.outputIndex}`));
  return found;
}

/**
 * Closing ends the desk's ability to pay, so money still in it would be left behind.
 * Refuses while the wallet holds the payment token, and also when the wallet cannot
 * be read: not knowing is not the same as empty.
 */
export async function assertDeskEmpty(record: DeploymentRecord, provider: Reader): Promise<void> {
  const nft = record.wallet.hash + record.wallet.tokenName;
  const wallet = (await provider.fetchAddressUTxOs(record.wallet.address)).find((u) => u.output.amount.some((a) => a.unit === nft));
  if (!wallet) {
    // Closed already, so there is nothing left in it.
    if (await deskClosed(record, provider)) return;
    throw new Error("The desk's wallet could not be read from the network, so it was not closed. Try again in a moment.");
  }
  for (const c of [record.asset, ...(record.moreAssets ?? [])]) {
    const held = BigInt(wallet.output.amount.find((a) => a.unit === c.unit)?.quantity ?? "0");
    if (held > 0n) {
      throw new Error(`This desk still holds ${Number(held) / 10 ** c.decimals} ${symbolOf(c.name)}. Pay it out before closing, or it will be left behind.`);
    }
  }
}

function signersOf(admin: Admin, signing?: AdminSigning): string[] {
  if (!admin.shared) return [admin.keyHash];
  if (signing && "setup" in signing) return [admin.shared.creator];
  const signers = signing?.signers ?? [];
  if (signers.length < admin.shared.threshold) throw new Error(`This needs ${admin.shared.threshold} administrators to sign.`);
  return signers;
}

/** An unsigned transaction that returns the stored outputs' ADA to the administrator. */
export async function buildRecoverStorage(opts: {
  record: DeploymentRecord;
  provider: Reader & IFetcher & ISubmitter;
  admin: { address: string; utxos: UTxO[] };
  /** For a shared administrator: who will sign. */
  signing?: AdminSigning;
}): Promise<{ tx: string; recovered: bigint; outputs: number }> {
  const { record, provider, admin } = opts;
  await assertDeskEmpty(record, provider);
  const outputs = await storageOutputs(record, provider);
  if (outputs.length === 0) throw new Error("The desk's stored scripts are already gone; there is nothing to take back.");
  const script = adminScriptCbor(record.roles.admin, record.networkId);
  const builder = new MeshTxBuilder({ fetcher: provider, submitter: provider });
  for (const u of outputs) {
    builder.txIn(u.input.txHash, u.input.outputIndex, u.output.amount, u.output.address).txInScript(script);
  }
  for (const k of signersOf(record.roles.admin, opts.signing)) builder.requiredSignerHash(k);
  if (opts.signing && "setup" in opts.signing) builder.invalidHereafter(Number(record.roles.admin.shared!.setupEndsSlot));
  builder.changeAddress(admin.address).selectUtxosFrom(admin.utxos);
  const tx = await builder.complete();
  const recovered = outputs.reduce((n, u) => n + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"), 0n);
  return { tx, recovered, outputs: outputs.length };
}

/** What co-signing a proposed recovery would do, and any reason not to. */
export async function checkRecoveryProposal(input: {
  record: DeploymentRecord;
  provider: Reader & { fetchUTxOs(txHash: string): Promise<UTxO[]> };
  tx: string;
  me: string;
}) {
  const admin = input.record.roles.admin.shared;
  if (!admin) throw new Error("This desk has a single administrator; there is nothing to co-sign.");
  await assertDeskEmpty(input.record, input.provider as never);
  return recoveryProblems({
    tx: input.tx,
    admin,
    storage: await storageOutputs(input.record, input.provider),
    me: input.me,
    resolveInput: async (ref) => (await input.provider.fetchUTxOs(ref.txHash)).find((u) => u.input.outputIndex === ref.outputIndex),
  });
}
