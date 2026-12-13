import { type Admin, adminScript, MAX_ADMINS } from "../adminPolicy.js";
import { COLLECTION_FEE_BPS } from "../collectionFee.js";
import { type PartEntry, output, serializeNativeScript, type UTxO } from "@meshsdk/core";

import { type Account, adminIdentity, type DeployContext, type DeployState, type Party, runDeploy, submit } from "./deploy.js";
import type { DeploymentRecord } from "./record.js";

// Deploying a desk for a customer from their own wallet.
//
// The same `runDeploy` that built the preprod desk does the work; what is new
// here is everything a person at a keyboard needs around it: a form that is
// checked before a single transaction is sent, a cost they can see first, and
// a funder who is at once the administrator and the one paying, so the coins
// meant for the two mints are set aside before anything is spent.

/** The shape a person fills in. Amounts are in the smallest unit. */
export type NewDeskForm = {
  approvers: Party[];
  threshold: number;
  /** Who the desk may pay when it starts. */
  suppliers: string[];
  /** Where the on-chain fee goes. */
  treasuryAddress: string;
  asset: { policy: string; name: string };
  tokenCapUnits: number;
  adaCapLovelace: number;
  maxFeeLovelace: number;
  feeBps: number;
  /** The Business plan's charge, made with the first payment of each period. Omit for Starter. */
  monthly?: { fee: number; periodMs: number };
  /** Payment token put into the desk at the start; 0 leaves it empty. */
  depositUnits: number;
  /**
   * Share the administrator: `others` plus the person creating the desk, any
   * `threshold` of whom must sign a later change. Omit for one administrator.
   */
  sharedAdmin?: { others: Party[]; threshold: number; setupSlots?: number };
  /** A second currency for the same desk, with its own daily limit. */
  second?: { asset: { policy: string; name: string }; tokenCapUnits: number; depositUnits: number };
};

/** ADA the desk's wallet starts with, to cover network fees on payments. */
export const FLOAT_LOVELACE = 15_000_000n;
/** The two coins set aside to start the Settings output and the wallet. */
export const SEED_LOVELACE = [12_000_000n, 13_000_000n] as const;
/**
 * What the funder needs before starting: about 108 ADA goes into the stored
 * scripts (a deposit the administrator can take back), plus the minimums on the Settings and wallet outputs, the float and
 * the fees, with room over.
 */
export const REQUIRED_LOVELACE = 160_000_000n;
/** More for a second currency: its own cap and fee scripts to store, and their two registrations. */
export const SECOND_CURRENCY_LOVELACE = 45_000_000n;

/**
 * Where a desk's scripts are stored: its administrator's native script. Wallets do not
 * watch script addresses, so no ordinary spend can take these outputs by accident, yet
 * the administrator (with a shared one, enough of its people) can spend them on purpose
 * and get the deposit back (see `recover.ts`).
 */
export function storageAddress(networkId: 0 | 1, admin: Admin): string {
  return serializeNativeScript(adminScript(admin), undefined, networkId).address;
}

const ADDRESS = /^addr(_test)?1[0-9a-z]{50,}$/;

/** Problems with a form, in plain words; empty when it is fine. */
export function formProblems(f: NewDeskForm, networkId: 0 | 1 = 0): string[] {
  const out: string[] = [];
  const prefix = networkId === 0 ? "addr_test1" : "addr1";
  const addr = (a: string) => ADDRESS.test(a) && a.startsWith(prefix);
  if (f.approvers.length < 1 || f.approvers.length > 12) out.push("Add between 1 and 12 approvers.");
  if (new Set(f.approvers.map((a) => a.keyHash)).size !== f.approvers.length) out.push("Each approver must be a different person.");
  if (f.approvers.some((a) => !addr(a.address))) out.push("An approver's address is not a valid address on this network.");
  if (!Number.isInteger(f.threshold) || f.threshold < 1 || f.threshold > f.approvers.length) {
    out.push("The number of approvals needed must be between 1 and the number of approvers.");
  }
  if (f.sharedAdmin) {
    const others = f.sharedAdmin.others;
    if (others.some((a) => !addr(a.address))) out.push("An administrator's address is not a valid address on this network.");
    if (new Set(others.map((a) => a.keyHash)).size !== others.length) out.push("Each administrator must be a different person.");
    if (others.length < 1 || others.length > MAX_ADMINS - 1) out.push(`A shared administrator needs between 1 and ${MAX_ADMINS - 1} other people.`);
    if (f.sharedAdmin.threshold < 2 || f.sharedAdmin.threshold > others.length + 1) out.push("At least 2 people, and at most all of them, must agree on an administrator change.");
  }
  if (f.suppliers.length < 1 || f.suppliers.length > 50) out.push("Add between 1 and 50 suppliers to start with; you can change the list later.");
  if (new Set(f.suppliers).size !== f.suppliers.length) out.push("A supplier is listed twice.");
  if (f.suppliers.some((a) => !addr(a))) out.push("A supplier's address is not a valid address on this network.");
  if (!addr(f.treasuryAddress)) out.push("The treasury address is not a valid address on this network.");
  const tokenOk = (a: { policy: string; name: string }) => /^[0-9a-f]{56}$/.test(a.policy) && /^([0-9a-f]{2})*$/.test(a.name) && a.name.length <= 64;
  if (!tokenOk(f.asset) || (f.second && !tokenOk(f.second.asset))) out.push("The payment token is not a valid policy id and name.");
  if (f.second) {
    if (f.second.asset.policy + f.second.asset.name === f.asset.policy + f.asset.name) out.push("The two currencies must be different.");
    if (!Number.isSafeInteger(f.second.tokenCapUnits) || f.second.tokenCapUnits < 1) out.push("The second currency's daily limit must be more than zero.");
    if (!Number.isSafeInteger(f.second.depositUnits) || f.second.depositUnits < 0) out.push("The starting deposit cannot be negative.");
  }
  if (!Number.isSafeInteger(f.tokenCapUnits) || f.tokenCapUnits < 1) out.push("The daily spending limit must be more than zero.");
  if (!Number.isSafeInteger(f.adaCapLovelace) || f.adaCapLovelace < 1_000_000) out.push("The daily ADA limit must be at least 1 ADA.");
  if (!Number.isSafeInteger(f.maxFeeLovelace) || f.maxFeeLovelace < 500_000 || f.maxFeeLovelace > 20_000_000) {
    out.push("The network-fee ceiling must be between 0.5 and 20 ADA.");
  }
  if (!Number.isInteger(f.feeBps) || f.feeBps < 1 || f.feeBps > 9_999) out.push("The Mensa fee must be between 0.01% and 99.99%.");
  if (f.monthly) {
    if (f.second) out.push("The Business plan is for desks with one currency.");
    if (f.tokenCapUnits <= f.monthly.fee) out.push(`On the Business plan the daily limit must be more than the monthly charge of ${f.monthly.fee / 1e6}.`);
  }
  if (!Number.isSafeInteger(f.depositUnits) || f.depositUnits < 0) out.push("The starting deposit cannot be negative.");
  return out;
}

const pureAda = (u: UTxO) => u.output.amount.every((a) => a.unit === "lovelace");
const lovelaceOf = (u: UTxO) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");

/** Held back for coins that carry tokens: the network keeps a minimum of ADA with them. */
const TOKEN_RESERVE_LOVELACE = 10_000_000n;

/** ADA the funder can put into a desk, including what sits beside tokens in the same coins. */
export function spendableLovelace(utxos: UTxO[]): bigint {
  const total = utxos.reduce((n, u) => n + lovelaceOf(u), 0n);
  const spare = utxos.every(pureAda) ? total : total - TOKEN_RESERVE_LOVELACE;
  return spare > 0n ? spare : 0n;
}

export type SelfServeInput = Omit<DeployContext, "accounts" | "threshold" | "params" | "asset"> & {
  /** The administrator, who also pays. */
  owner: Account;
  form: NewDeskForm;
  /** Fewer coins than a deploy needs, in plain words. */
  onProgress?: (step: string) => void;
};

/**
 * Deploy a desk for `owner`. Resumable: pass the same `state` back after a failure and
 * it carries on from the last confirmed transaction.
 */
export async function deployDesk(input: SelfServeInput): Promise<DeploymentRecord> {
  const { owner, form, state } = input;
  const problems = formProblems(form, input.networkId);
  if (problems.length > 0) throw new Error(problems.join(" "));

  const ctx = input as unknown as DeployContext;
  const shared = form.sharedAdmin
    ? { threshold: form.sharedAdmin.threshold, setupSlots: form.sharedAdmin.setupSlots, keyHashes: [owner.keyHash, ...form.sharedAdmin.others.map((a) => a.keyHash)] }
    : undefined;
  if (shared && new Set(shared.keyHashes).size !== shared.keyHashes.length) throw new Error("You are already an administrator; add other people.");
  const note = (m: string) => {
    input.log(m);
    input.onProgress?.(m);
  };

  // Two coins of known size, so the Settings output and the wallet each have a seed
  // that nothing else will spend.
  if (!state.settingsSeed || !state.walletSeed) {
    if (!state.prepTx) {
      const have = spendableLovelace(await owner.wallet.getUtxos());
      const need = REQUIRED_LOVELACE + (form.second ? SECOND_CURRENCY_LOVELACE : 0n);
      if (have < need) {
        throw new Error(
          `This wallet holds ${Number(have) / 1e6} test ADA it can spend; a desk needs about ${Number(need) / 1e6}.`,
        );
      }
      note("setting coins aside");
      const parts: PartEntry[] = SEED_LOVELACE.map((v) => output({ address: owner.address, value: { lovelace: v } }));
      // A wallet whose ADA sits beside tokens has no plain coin to pay fees and
      // collateral from once the seeds are set aside; make it one.
      const plain = (await owner.wallet.getUtxos()).filter(pureAda).reduce((n, u) => n + lovelaceOf(u), 0n);
      if (plain < need) parts.push(output({ address: owner.address, value: { lovelace: need - SEED_LOVELACE[0] - SEED_LOVELACE[1] } }));
      state.prepTx = await submit(ctx, owner, await input.build(owner, parts));
      await input.save(state);
    }
    const made = (await input.provider.fetchUTxOs(state.prepTx)).filter((u) => u.output.address === owner.address);
    const find = (v: bigint) => made.find((u) => lovelaceOf(u) === v && pureAda(u));
    const [a, b] = SEED_LOVELACE.map(find);
    if (!a || !b) throw new Error("The coins set aside for the desk were not found; start again.");
    state.settingsSeed = { txHash: a.input.txHash, outputIndex: a.input.outputIndex };
    state.walletSeed = { txHash: b.input.txHash, outputIndex: b.input.outputIndex };
    await input.save(state);
  }

  // The creator's own authority ends at the deadline, and the wallet cannot be made without it.
  if (shared && state.adminSetupEndsSlot && !state.mintTx && input.currentSlot && (await input.currentSlot()) >= Number(state.adminSetupEndsSlot)) {
    throw new Error("The two hours for setting up a shared desk have passed. Start a new desk.");
  }
  // The stored scripts are held by the administrator itself, so a shared one needs
  // the same people to take the deposit back.
  const identity = await adminIdentity({ accounts: { admin: owner } as DeployContext["accounts"], sharedAdmin: shared, currentSlot: input.currentSlot, state, save: input.save });

  return runDeploy({
    ...ctx,
    accounts: {
      admin: owner,
      requester: owner,
      approvers: form.approvers,
      treasury: { address: form.treasuryAddress },
      suppliers: form.suppliers.map((address) => ({ address })),
      refHolder: { address: storageAddress(input.networkId, identity) },
    },
    ...(shared ? { sharedAdmin: shared } : {}),
    threshold: form.threshold,
    asset: form.asset,
    ...(form.second ? { moreCurrencies: [{ asset: form.second.asset, capUnits: form.second.tokenCapUnits, depositUnits: form.second.depositUnits }] } : {}),
    params: {
      tokenCapUnits: form.tokenCapUnits,
      tokenCapIntervalMs: 24 * 3_600_000,
      adaCapLovelace: form.adaCapLovelace,
      maxFeeLovelace: form.maxFeeLovelace,
      feeBps: form.feeBps,
      ...(form.monthly ? { monthly: form.monthly } : {}),
      collectionBps: COLLECTION_FEE_BPS,
      applyDelayMs: 3_600_000,
      depositUnits: form.depositUnits,
      depositLovelace: FLOAT_LOVELACE,
    },
    log: note,
  });
}
