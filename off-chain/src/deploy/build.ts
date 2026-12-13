import { deserializeAddress, deserializeDatum, type PartEntry, serializePlutusScript, TxBuilder, type UTxO } from "@meshsdk/core";

import { currencyConfigs, currencyRuleKeys, type Desk, type DeskState } from "../desk.js";
import { periodEnd } from "../assetPeriodLimit.js";
import { buildDepositParts, buildSweepParts } from "../deposit.js";
import { virtualAccountScript } from "../virtualAccount.js";
import { buildPaymentParts } from "../payment.js";
import { currentSettingsUtxo, currentWalletUtxo } from "./chain.js";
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
  const state: DeskState = { token: stateOf(desk.hashes.tokenCap), ada: stateOf(desk.hashes.adaCap) };
  // Read from the hashes alone, which is all a deployed record has to give.
  const further = [];
  for (let i = 1; desk.hashes[currencyRuleKeys(i).tokenCap]; i++) further.push(stateOf(desk.hashes[currencyRuleKeys(i).tokenCap]));
  if (further.length > 0) state.more = further;
  if (desk.config?.monthly) {
    const paidUntil = spenders.find((e) => e.k.bytes === desk.hashes.treasuryFee)?.v.fields?.[0]?.int;
    if (paidUntil === undefined) throw new Error("the wallet datum has no monthly charge state");
    state.plan = { paidUntil: Number(paidUntil) };
  }
  return state;
}

/** The script hashes the wallet datum currently lists, one per rule: spending rules, then deposit rules. */
export function datumScriptHashes(walletUtxo: UTxO): string[] {
  return [...datumRules(walletUtxo, 0), ...datumRules(walletUtxo, 1)];
}

/** The hashes of the rules a payment runs. */
export function datumSpenderHashes(walletUtxo: UTxO): string[] {
  return datumRules(walletUtxo, 0);
}

function datumRules(walletUtxo: UTxO, field: 0 | 1): string[] {
  const raw = walletUtxo.output.plutusData;
  if (!raw) throw new Error("the wallet UTxO carries no inline datum");
  const rules = (deserializeDatum(raw) as Plutus).fields?.[field]?.map;
  if (!rules) throw new Error("the wallet datum has an unexpected shape");
  return rules.map((e) => e.k.bytes ?? "");
}

export type BuildPaymentInput = {
  record: DeploymentRecord;
  provider: Reader & ConstructorParameters<typeof TxBuilder>[0]["provider"];
  supplierAddress: string;
  /** Only for demonstrating a refusal: pay with a different fee rate than the desk's. The desk's own scripts are unchanged. */
  feeBpsOverride?: number;
  /** Token units (6 decimals) paid to the supplier; the fee is added on top. */
  amount: number;
  /** Which of the desk's currencies to pay in; the main one if omitted. */
  unit?: string;
  /** A batch payment; `amount` is then the total of the lines. */
  lines?: { supplierAddress: string; amount: number | string }[];
  invoiceHash: string;
  invoiceId: string;
  /** Key hashes that will sign; at least the Settings threshold. */
  signers: string[];
  payer: { address: string; utxos: UTxO[] };
  /** How long approvers have to sign, in ms. */
  windowMs: number;
  now?: number;
};

/** Least time a payment needs to be signed in; below this the app asks to wait for the next period. */
export const MIN_WINDOW_MS = 15 * 60_000;
/** Kept clear of the period boundary: the caps need the whole window inside one period. */
const BOUNDARY_MARGIN_MS = 60_000;

/**
 * The spending caps need a transaction's whole validity window inside one
 * period, so a window that would cross the next reset is cut short. Returns the
 * window actually usable and whether it was shortened, or null when too little
 * of the period is left to sign in.
 */
export function windowWithinPeriods(validFrom: number, wantedMs: number, intervals: number[]): { windowMs: number; shortened: boolean } | null {
  const end = Math.min(...intervals.map((i) => periodEnd(validFrom, i))) - BOUNDARY_MARGIN_MS;
  const usable = Math.min(wantedMs, end - validFrom);
  if (usable < MIN_WINDOW_MS) return null;
  return { windowMs: usable, shortened: usable < wantedMs };
}

export type BuiltPayment = {
  tx: string;
  fee: number;
  /** The part of `fee` that is the monthly charge; 0 when none is due. */
  charge: number;
  nextState: DeskState;
  /** POSIX ms after which the transaction is no longer valid. */
  validUntil: number;
  /** True when the approval window was cut short so it ends before the caps reset. */
  shortened: boolean;
};

/** How far back the validity window starts: slack for clock skew and a lagging indexer. */
export const VALID_FROM_SLACK_MS = 5 * 60_000;

export async function buildPayment(input: BuildPaymentInput): Promise<BuiltPayment> {
  const { record, provider } = input;
  if (record.network !== "preprod") throw new Error("in-app building supports the preprod deployment only");
  const loaded = loadDeployment(record);
  const walletUtxo = await currentWalletUtxo(provider, record);
  const onChain = new Set(datumScriptHashes(walletUtxo));
  const stale = Object.entries(record.desk.hashes).filter(([, h]) => !onChain.has(h)).map(([k]) => k);
  if (stale.length > 0) {
    throw new Error(`The deployment record is out of date: the wallet on chain no longer lists its ${stale.join(", ")} rule. If the supplier list was changed, apply that change first.`);
  }
  const validFrom = (input.now ?? Date.now()) - VALID_FROM_SLACK_MS;
  const fit = windowWithinPeriods(validFrom, input.windowMs + VALID_FROM_SLACK_MS, [
    ...currencyConfigs(record.desk.config).map((c) => c.tokenCap.interval),
    record.desk.config.adaCap.interval,
  ]);
  if (!fit) {
    throw new Error("The spending caps reset in under 15 minutes (at 00:00 UTC), too little time to collect signatures. Build this payment again just after the reset.");
  }
  const currentState = readDeskState(loaded.desk, walletUtxo);
  // A window that ran past the paid month would be charged for the next one, so end it there if there is time to sign.
  const paidFor = (currentState.plan?.paidUntil ?? 0) - validFrom;
  const windowMs = loaded.desk.config.monthly && paidFor >= MIN_WINDOW_MS ? Math.min(fit.windowMs, paidFor) : fit.windowMs;
  const built = buildPaymentParts({
    desk: loaded.desk,
    refs: loaded.refs,
    walletUtxo,
    settingsUtxo: await currentSettingsUtxo(provider, record),
    currentState,
    supplierAddress: input.supplierAddress,
    amount: input.amount,
    unit: input.unit,
    lines: input.lines,
    feeBps: input.feeBpsOverride ?? record.desk.config.feeBps,
    invoiceHash: input.invoiceHash,
    invoiceId: input.invoiceId,
    signers: input.signers,
    validFrom,
    windowMs,
  });
  const { tx } = await new TxBuilder({ network: "preprod", provider }).build(built.parts as PartEntry[], {
    payer: { changeAddress: input.payer.address, utxos: input.payer.utxos },
  });
  return { tx, fee: built.fee, charge: built.charge, nextState: built.nextState, validUntil: validFrom + windowMs, shortened: windowMs < input.windowMs + VALID_FROM_SLACK_MS };
}

const RULE_NAMES: Record<string, string> = {
  recipients: "supplier allow-list",
  assets: "asset allow-list",
  tokenCap: "spending cap for the payment token",
  adaCap: "ADA spending cap",
  feeCap: "network-fee ceiling",
  treasuryFee: "treasury fee",
  tokenCap2: "spending cap for the second currency",
  treasuryFee2: "treasury fee for the second currency",
  collectionFee: "collection fee",
  collectionFee2: "collection fee for the second currency",
};

/**
 * Which desk rule a script-evaluation failure names. The chain numbers the
 * withdrawal scripts in ascending script-hash order ("Reward[1] failed"), so
 * the index points at the rule at that position. Null when the message is not
 * a script failure.
 */
export function refusingRule(message: string, record: DeploymentRecord): string | null {
  const byHash = Object.entries(record.desk.hashes).find(([, h]) => message.includes(h));
  if (byHash) return RULE_NAMES[byHash[0]] ?? byHash[0];
  const m = /Reward\[(\d+)\]/.exec(message);
  if (!m) return null;
  const name = Object.entries(record.desk.hashes).filter(([k]) => !k.startsWith("collectionFee")).sort(([, a], [, b]) => (a < b ? -1 : 1))[Number(m[1])]?.[0];
  return name ? (RULE_NAMES[name] ?? name) : null;
}

export type BuildDepositInput = {
  record: DeploymentRecord;
  provider: Reader & ConstructorParameters<typeof TxBuilder>[0]["provider"];
  /** Token units in the smallest unit (6 decimals). */
  amount: bigint;
  /** Which of the desk's currencies; the main one if omitted. */
  unit?: string;
  requestId: string;
  reference: string;
  /** ADA (lovelace) to add to the wallet; with this set, `amount` may be 0. */
  lovelace?: bigint;
  /** Whoever pays: their address and spendable outputs. Needs no key of the desk. */
  payer: { address: string; utxos: UTxO[] };
};

/** Build a deposit into the desk's wallet from the deployment record. Unsigned; the payer's wallet signs and submits it. */
export async function buildDeposit(input: BuildDepositInput): Promise<{ tx: string }> {
  const { record, provider } = input;
  if (record.network !== "preprod") throw new Error("in-app building supports the preprod deployment only");
  const loaded = loadDeployment(record);
  const walletUtxo = await currentWalletUtxo(provider, record);
  const onChain = new Set(datumScriptHashes(walletUtxo));
  const stale = Object.entries(record.desk.hashes).filter(([, h]) => !onChain.has(h)).map(([k]) => k);
  if (stale.length > 0) throw new Error("The desk's rules changed since this page was prepared. Reload and try again.");
  const parts = buildDepositParts({
    desk: loaded.desk,
    refs: loaded.refs,
    walletUtxo,
    currentState: readDeskState(loaded.desk, walletUtxo),
    signer: deserializeAddress(input.payer.address).pubKeyHash,
    amount: input.amount,
    unit: input.unit,
    requestId: input.requestId,
    reference: input.reference,
    lovelace: input.lovelace,
  });
  const { tx } = await new TxBuilder({ network: "preprod", provider }).build(parts as PartEntry[], {
    payer: { changeAddress: input.payer.address, utxos: input.payer.utxos },
  });
  return { tx };
}

export type BuildSweepInput = {
  record: DeploymentRecord;
  provider: Reader & ConstructorParameters<typeof TxBuilder>[0]["provider"] & { fetchAddressUTxOs(address: string): Promise<UTxO[]> };
  order: string;
  /** Anyone: they pay the network fee and get nothing from the account. */
  payer: { address: string; utxos: UTxO[] };
};

/** Build the transaction that moves an order's account into the desk. Unsigned. */
export async function buildSweep(input: BuildSweepInput): Promise<{ tx: string }> {
  const { record, provider, order } = input;
  const loaded = loadDeployment(record);
  const script = virtualAccountScript(loaded.desk.config, order);
  const accountUtxos = await provider.fetchAddressUTxOs(serializePlutusScript(script, undefined, record.networkId).address);
  const walletUtxo = await currentWalletUtxo(provider, record);
  const onChain = new Set(datumScriptHashes(walletUtxo));
  if (Object.values(record.desk.hashes).some((h) => !onChain.has(h))) throw new Error("The desk's rules changed since this page was prepared. Reload and try again.");
  const parts = buildSweepParts({ desk: loaded.desk, refs: loaded.refs, walletUtxo, currentState: readDeskState(loaded.desk, walletUtxo), script, accountUtxos, order });
  const { tx } = await new TxBuilder({ network: "preprod", provider }).build(parts as PartEntry[], {
    payer: { changeAddress: input.payer.address, utxos: input.payer.utxos },
  });
  return { tx };
}
