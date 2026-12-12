import type { DeploymentRecord } from "@mensa/deploy/record";
import type { DeployState } from "@mensa/deploy/deploy";
import type { NewDeskForm } from "@mensa/deploy/selfServe";

import { api } from "./api";
import { saveDeskMeta } from "./deployment";
import { builderProvider } from "./provider";
import type { Wallet } from "./wallet";

// Making a desk from the browser: the same `runDeploy` the preprod command used,
// with the person's own wallet as the one that signs and pays. The person
// confirms each transaction in their wallet (about seven); nothing is kept by
// us that could spend their money.

const KEY = "mensa.deploy";

/** A desk that is part-made: what was asked for, and how far the network got. */
export type InProgress = { funder: string; name: string; form: NewDeskForm; state: DeployState; names: Record<string, string> };

export function loadInProgress(funder: string): InProgress | null {
  try {
    const found = JSON.parse(localStorage.getItem(KEY) ?? "null") as InProgress | null;
    return found && found.funder === funder ? found : null;
  } catch {
    return null;
  }
}
export const saveInProgress = (p: InProgress) => localStorage.setItem(KEY, JSON.stringify(p));
export const clearInProgress = () => localStorage.removeItem(KEY);

/** The steps a person sees, in order; `stepOf` maps what the deploy reports onto them. */
export function deploySteps(form?: Pick<NewDeskForm, "sharedAdmin">): string[] {
  return [
    "Setting coins aside for the desk",
    ...(form?.sharedAdmin ? ["Setting up the shared administrator"] : []),
    "Creating the approver list",
    "Storing the desk's rules (1 of 3)",
    "Storing the desk's rules (2 of 3)",
    "Storing the desk's rules (3 of 3)",
    "Creating the desk's wallet",
    "Adding the starting funds",
  ];
}

export function stepOf(message: string, shared = false): number | null {
  if (/coins aside/.test(message)) return 0;
  if (/shared administrator/.test(message)) return 1;
  const extra = shared ? 1 : 0;
  if (/Settings output/.test(message)) return 1 + extra;
  const batch = /batch (\d) of/.exec(message);
  if (batch) return 1 + extra + Number(batch[1]);
  if (/minting the wallet/.test(message)) return 5 + extra;
  if (/depositing/.test(message)) return 6 + extra;
  return null;
}

/** Make the desk. Resumes where it stopped when given the saved `state`. */
export async function makeDesk(opts: {
  wallet: Wallet;
  progress: InProgress;
  onStep: (index: number) => void;
}): Promise<DeploymentRecord> {
  const { wallet, progress, onStep } = opts;
  if (wallet.networkId !== 0) throw new Error("Switch your wallet to the Cardano preprod test network first.");
  const [mesh, { deployDesk }, provider] = await Promise.all([import("@meshsdk/core"), import("@mensa/deploy/selfServe"), builderProvider()]);

  // Pure-ADA coins first, smallest first: the order a deploy prefers to pick seeds in.
  const getUtxos = async () => {
    const all = await provider.fetchAddressUTxOs(wallet.address);
    const lovelace = (u: (typeof all)[number]) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
    return [...all].sort((a, b) => Number(lovelace(a) - lovelace(b)));
  };
  const owner = {
    address: wallet.address,
    keyHash: wallet.keyHash,
    wallet: {
      getUtxos,
      // The wallet returns only its witnesses; merge them into the transaction before sending.
      signTx: async (tx: string) => mesh.addWitnesses(tx, await wallet.api.signTx(tx, true)),
      submitTx: (tx: string) => wallet.api.submitTx(tx),
    },
  };

  return deployDesk({
    network: "preprod",
    networkId: 0,
    provider: provider as never,
    build: async (payer, parts, utxos) => {
      const { tx } = await new mesh.TxBuilder({ network: "preprod", provider }).build(parts, {
        payer: { changeAddress: payer.address, utxos: utxos ?? (await payer.wallet.getUtxos()) },
      });
      return tx;
    },
    txServices: { fetcher: provider, submitter: provider } as never,
    settleMs: 15_000,
    currentSlot: async () => mesh.unixTimeToEnclosingSlot(Date.now(), mesh.SLOT_CONFIG_NETWORK.preprod),
    state: progress.state,
    save: (s) => saveInProgress({ ...progress, state: s }),
    log: (m) => {
      const i = stepOf(m, Boolean(progress.form.sharedAdmin));
      if (i !== null) onStep(i);
    },
    owner: owner as never,
    form: progress.form,
  });
}

/** After the chain work: publish the record, name the desk and its people, and clear the saved progress. */
export async function publishDesk(record: DeploymentRecord, progress: InProgress): Promise<void> {
  const wallet = record.wallet.address;
  await api.publishDesk(record);
  await api.createDeskFor(wallet, {
    name: progress.name,
    approvers: record.roles.approvers.map((a) => a.keyHash),
    threshold: record.settings.threshold,
  });
  // Names are a convenience; a failure to save one must not undo a desk that exists.
  const keyOf = new Map(record.roles.approvers.map((x) => [x.address, x.keyHash]));
  const named = Object.entries(progress.names).map(([address, name]) => [address, name.trim() === "You" ? "Administrator" : name] as const);
  // Screens look a person up by address or by key hash, so save both.
  const saves = named.flatMap(([address, name]) => [[address, name], ...(keyOf.has(address) ? [[keyOf.get(address) as string, name]] : [])]);
  saveDeskMeta(wallet, { name: progress.name, labels: Object.fromEntries(saves) });
  await Promise.allSettled(saves.map(([key, name]) => api.setLabelFor(wallet, key, name)));
  clearInProgress();
}
