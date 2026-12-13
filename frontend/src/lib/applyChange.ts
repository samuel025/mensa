import { defaultCoSigners } from "./admins";
import { api } from "./api";
import { short } from "./format";
import type { LiveDesk } from "./liveDesk";
import { builderProvider } from "./provider";
import type { Wallet } from "./wallet";
import type { RulesChange } from "@mensa/deploy/versions";

// Applying a change to the desk's rules from the browser, with the admin's
// wallet. Two admin transactions (swap the changed scripts, publish them), each
// confirmed in the wallet, then the new version is recorded. Shared by the
// Suppliers and Settings screens.

export type Step = { label: string; state: "todo" | "doing" | "done" | "failed"; detail?: string };

export const CHANGE_STEPS = [
  "Prepare the change",
  "Approve in your wallet (1 of 2)",
  "Approve in your wallet (2 of 2)",
  "Wait for the network",
  "Save the new settings",
];

/** On a desk with a shared administrator, saving only starts the change. */
export const PROPOSE_STEPS = ["Prepare the change", "Sign in your wallet", "Ask the others to sign"];
export const stepsFor = (live: LiveDesk, resumable = false) => (live.record.roles.admin.shared && !resumable ? PROPOSE_STEPS : CHANGE_STEPS);

export type Mark = (i: number, state: Step["state"], detail?: string) => void;

/** What the change would do, or why it cannot be done. Pure; no chain access. */
export async function previewRulesChange(live: LiveDesk, change: RulesChange) {
  const lib = await import("@mensa/deploy/versions");
  const p = lib.previewChange(live.record, change);
  // The swap already happened on chain but the new scripts were never published.
  const resumable = p.changed.length > 0 && p.changed.every((k) => live.datumHashes.includes(p.newHashes[k]));
  return { ...p, resumable };
}

/** What an administrator transaction needs from the browser: the chain, a builder and the wallet's coins. */
export async function chainTools(wallet: Wallet) {
  const [provider, mesh] = await Promise.all([builderProvider(), import("@meshsdk/core")]);
  const build: import("@mensa/deploy/versions").BuildTx = async (parts, payer) => {
    const { tx } = await new mesh.TxBuilder({ network: "preprod", provider }).build(parts, {
      payer: { changeAddress: payer.address, utxos: payer.utxos },
    });
    return tx;
  };
  const admin = async () => {
    const utxos = await provider.fetchAddressUTxOs(wallet.address);
    if (utxos.length === 0) throw new Error("The administrator's wallet has no test funds, or the network could not be reached.");
    return { address: wallet.address, utxos };
  };
  const waitFor = async (hash: string) => {
    const until = Date.now() + 240_000;
    while (Date.now() < until) {
      try {
        if ((await provider.fetchUTxOs(hash)).length > 0) return;
      } catch {
        // not indexed yet
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
    throw new Error("The network is taking longer than usual. Reload this page in a minute and save again: steps already done are not repeated.");
  };
  return { provider, mesh, build, admin, waitFor };
}

export async function applyRulesChange(opts: { wallet: Wallet; live: LiveDesk; change: RulesChange; mark: Mark; coSigners?: string[] }): Promise<"applied" | "proposed"> {
  const { wallet, live, change, mark } = opts;
  const record = live.record;
  const lib = await import("@mensa/deploy/versions");
  const { provider, mesh, build, admin, waitFor } = await chainTools(wallet);

  const preview = lib.previewChange(record, change);
  if (preview.changed.length === 0) {
    throw new Error(change.suppliers ? "That address is also an approver's, so the desk's rule already covers it and nothing would change." : "Nothing changes.");
  }
  const swapped = preview.changed.every((k) => live.datumHashes.includes(preview.newHashes[k]));
  let at = 0;
  // A shared administrator: build and sign it here, and leave it for the others.
  // Once the swap is on chain, publishing the new scripts needs only one of them.
  if (record.roles.admin.shared && !swapped) {
    try {
      mark(0, "doing");
      const signers = [wallet.keyHash, ...(opts.coSigners ?? defaultCoSigners(record, wallet.keyHash))];
      const planned = await lib.buildRulesChange({ record, build, admin: await admin(), provider, signing: { signers }, ...change });
      mark(0, "done");
      at = 1;
      mark(1, "doing", "check your wallet");
      const witness = await wallet.api.signTx(planned.tx, true);
      mark(1, "done");
      at = 2;
      mark(2, "doing");
      const proposal = await api.propose({ kind: "rules", change, unsignedTx: planned.tx, signers, createdBy: wallet.keyHash });
      await api.signProposal(proposal.id, witness);
      mark(2, "done", "waiting for them");
      announceProposals();
      return "proposed";
    } catch (e) {
      mark(at, "failed", e instanceof Error ? e.message.slice(0, 200) : "failed");
      throw e;
    }
  }
  const { coinsAfter, declined } = await import("@mensa/deploy/chained");
  const send = async (tx: string) => wallet.api.submitTx(await mesh.addWitnesses(tx, await wallet.api.signTx(tx, true)));
  let swapHash: string | null = null;
  try {
    mark(0, "doing");
    const paying = await admin();
    const input = { record, build, admin: paying, ...change };
    const planned = swapped ? null : await lib.buildRulesChange({ ...input, provider });
    mark(0, "done", swapped ? "already done, continuing" : undefined);

    at = 1;
    if (planned) {
      mark(1, "doing", "check your wallet");
      swapHash = await send(planned.tx);
      mark(1, "done", short(swapHash, 10, 6));
    } else {
      mark(1, "done", "skipped");
    }

    // The second transaction publishes the new scripts. It is built from the change
    // of the first, so both can be signed one after the other.
    at = 2;
    mark(2, "doing", "check your wallet");
    const publish = async (utxos: typeof paying.utxos) => {
      const refs = await lib.buildRulesReferences({ ...input, admin: { address: paying.address, utxos } });
      return { changed: refs.changed, hash: await send(refs.tx) };
    };
    let published;
    try {
      published = await publish(planned ? coinsAfter(paying.utxos, planned.tx, paying.address) : paying.utxos);
    } catch (e) {
      // A wallet that will not sign against unconfirmed money: wait, then ask again.
      if (!swapHash || declined(e)) throw e;
      mark(2, "doing", "waiting for the first step, then your wallet will ask again");
      await waitFor(swapHash);
      published = await publish((await admin()).utxos);
    }
    mark(2, "done", short(published.hash, 10, 6));

    at = 3;
    mark(3, "doing");
    if (swapHash) await waitFor(swapHash);
    await waitFor(published.hash);
    mark(3, "done");

    at = 4;
    mark(4, "doing");
    const outs = await lib.findReferenceOutputs(provider, published.hash, record, published.changed.length);
    const version = lib.versionAfter(record, change, published.changed, outs);
    await api.addDeskVersion(version);
    // Other screens share a short-lived read of the desk; make them see the new one.
    await (await import("./liveDesk")).loadLiveDeskCached(true).catch(() => undefined);
    mark(4, "done");
    return "applied";
  } catch (e) {
    // If the first step went out, let it arrive before handing back, so that
    // saving again carries on from it instead of sending it twice.
    if (swapHash) await waitFor(swapHash).catch(() => undefined);
    mark(at, "failed", e instanceof Error ? e.message.slice(0, 200) : "failed");
    throw e;
  }
}

/** A wallet or network failure as something a person can act on. */
export function friendlyError(e: unknown, fallback = "The change did not complete."): string {
  const m = e instanceof Error ? e.message : String((e as { info?: string })?.info ?? "");
  const info = String((e as { info?: string })?.info ?? "");
  if (/declin|cancel|reject|denied/i.test(`${m} ${info}`)) return "You cancelled in your wallet. Nothing was changed; you can save again when ready.";
  return m || fallback;
}

/** Tells the list of waiting changes to read again. */
export const PROPOSALS_CHANGED = "mensa:proposals";
export const announceProposals = () => window.dispatchEvent(new Event(PROPOSALS_CHANGED));
