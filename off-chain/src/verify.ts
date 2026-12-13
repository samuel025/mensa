import { type AccountOf, noteIsHonest } from "./audit.js";
import { validOrderId, virtualAccountAddress } from "./virtualAccount.js";
import { signedKeyHashes } from "@meshsdk/core";
import { buildRewardAddress, CredentialType } from "@meshsdk/core-cst";

import { currenciesOf, type DeploymentRecord } from "./deploy/record.js";
import { datumSpenderHashes } from "./deploy/build.js";
import { decodeSettings, settingsFromData } from "./deploy/settingsDatum.js";

// An independent check of a payment, from a transaction id.
//
// Nothing here trusts Mensa's backend or database. It reads the transaction and
// the wallet output it spent straight from a chain index (Koios), and answers
// from what the chain itself recorded: which rule scripts the wallet listed,
// whether they all ran and passed, who was paid, how much went to the treasury,
// and whose signatures are on the transaction. The only things it takes from a
// deployment record are the desk's public identity: the wallet and treasury
// addresses, the asset, the fee rate and the approvers.

export type VerifyContext = {
  networkId: 0 | 1;
  walletAddress: string;
  treasuryAddress: string;
  assetUnit: string;
  /** Every currency of the desk, the main one first, with the name to show for it. */
  currencies?: { unit: string; symbol: string }[];
  feeBps: number;
  /** The desk's monthly charge, if it is on the Business plan. */
  monthlyFee?: number;
  /** The team when the desk was made; the one a payment actually read is taken from the transaction. */
  approvers: string[];
  threshold: number;
  /** Where the desk's Settings live, to read that team. */
  settings?: { address: string; unit: string };
  /** Rule script hash -> name, for describing the rules that ran. Unknown hashes are still checked. */
  ruleNames: Record<string, string>;
  /** Suppliers the desk is recorded as paying; a payee outside it is reported, not failed (the list can change). */
  knownSuppliers: string[];
  /** Metadata label the invoice receipt is written under. */
  receiptLabel: number;
  /** Each order's own account address, to check what a collection says it is for. */
  accountOf?: AccountOf;
};

export const RULE_LABELS: Record<string, string> = {
  recipients: "supplier allow-list",
  assets: "asset allow-list",
  tokenCap: "spending cap",
  adaCap: "ADA cap",
  feeCap: "network-fee ceiling",
  treasuryFee: "Mensa treasury fee",
  tokenCap2: "second currency's spending cap",
  treasuryFee2: "second currency's treasury fee",
  collectionFee: "collection fee",
  collectionFee2: "second currency's collection fee",
};

export function contextFromRecord(record: DeploymentRecord, receiptLabel = 7770): VerifyContext {
  return {
    networkId: record.networkId,
    walletAddress: record.wallet.address,
    accountOf: (order) => (validOrderId(order) ? virtualAccountAddress(record.desk.config, order, record.networkId) : null),
    treasuryAddress: record.roles.treasury.address,
    assetUnit: record.asset.unit,
    currencies: currenciesOf(record).map((c) => ({ unit: c.unit, symbol: c.symbol })),
    feeBps: record.desk.config.feeBps,
    ...(record.desk.config.monthly ? { monthlyFee: record.desk.config.monthly.fee } : {}),
    approvers: record.roles.approvers.map((a) => a.keyHash),
    threshold: record.settings.threshold,
    settings: { address: record.settings.address, unit: record.settings.policy + record.settings.tokenName },
    ruleNames: Object.fromEntries(Object.entries(record.desk.hashes).map(([k, h]) => [h, RULE_LABELS[k] ?? k])),
    knownSuppliers: record.desk.config.suppliers,
    receiptLabel,
  };
}

export type CheckState = "pass" | "fail" | "info";
export type Check = { id: string; label: string; state: CheckState; detail?: string };

export type VerifyResult = {
  txHash: string;
  verdict: "verified" | "failed" | "not_found";
  checks: Check[];
  /** "deposit" when the transaction put money into the wallet against a payment request. */
  kind: "payment" | "deposit";
  /** `supplier` is the first payee; a batch payment has several in `payees`, and `amount` is their total. */
  payment: { supplier: string; amount: bigint; fee: bigint; total: bigint; payees: { address: string; amount: bigint }[] } | null;
  /** The currency paid or deposited, and its name. */
  unit: string;
  symbol: string;
  /** For a deposit: what the wallet gained and which request it settles. */
  deposit: { amount: bigint; requestId: string; reference: string | null } | null;
  invoice: { id: string | null; hash: string | null } | null;
  block: number | null;
  at: number | null;
  approvedBy: string[];
};

type Io = {
  payment_addr?: { bech32: string };
  value: string;
  tx_hash?: string;
  tx_index?: number;
  asset_list?: { policy_id: string; asset_name: string; quantity: string }[];
  inline_datum?: { bytes?: string | null; value?: unknown } | null;
  datum_hash?: string | null;
};
type KoiosTx = {
  tx_hash: string;
  block_height: number;
  tx_timestamp: number;
  inputs: Io[];
  outputs: Io[];
  reference_inputs?: Io[] | null;
  withdrawals?: { stake_addr: string; amount: string }[] | null;
  plutus_contracts?: { script_hash: string; valid_contract: boolean }[] | null;
  metadata?: Record<string, { id?: string; hash?: string }> | null;
};

export type VerifyOptions = {
  /** Koios API base, e.g. https://preprod.koios.rest/api/v1, or the Mensa backend's /api/chain pass-through. */
  baseUrl: string;
  token?: string;
  fetch?: typeof fetch;
  /** If given, the receipt's invoice fingerprint must match this one (the SHA-256 of the invoice file). */
  expectInvoiceHash?: string;
};

/** The approvers in force for `tx`, from its Settings reference input; the desk's first team if it cannot be read. */
function teamIn(tx: KoiosTx, ctx: VerifyContext): { approvers: string[]; threshold: number } {
  const s = ctx.settings;
  const used = s && (tx.reference_inputs ?? []).find((i) => addr(i) === s.address && qty(i, s.unit) === 1n);
  const datum = used ? used.inline_datum : undefined;
  if (datum?.value || datum?.bytes) {
    const { current } = datum.value ? settingsFromData(datum.value) : decodeSettings(datum.bytes!);
    return { approvers: current.members, threshold: current.threshold };
  }
  return { approvers: ctx.approvers, threshold: ctx.threshold };
}

const addr = (x: Io) => x.payment_addr?.bech32 ?? "";
const qty = (x: Io, unit: string) =>
  (x.asset_list ?? []).filter((a) => a.policy_id + a.asset_name === unit).reduce((n, a) => n + BigInt(a.quantity), 0n);
const short = (s: string, h = 10, t = 6) => (s.length <= h + t + 1 ? s : `${s.slice(0, h)}…${s.slice(-t)}`);
const units = (n: bigint, decimals = 6) => {
  const base = 10n ** BigInt(decimals);
  const frac = (n % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${(n / base).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${frac.padEnd(2, "0")}`;
};

export async function verifyPayment(txHash: string, ctx: VerifyContext, opts: VerifyOptions): Promise<VerifyResult> {
  const base = opts.baseUrl.replace(/\/+$/, "");
  const post = async <T>(path: string, body: unknown): Promise<T> => {
    const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    const res = await (opts.fetch ?? fetch)(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`the chain index answered ${res.status} for ${path}`);
    return (await res.json()) as T;
  };
  const currencies = ctx.currencies ?? [{ unit: ctx.assetUnit, symbol: "USDCx" }];
  const empty: VerifyResult = { txHash, unit: ctx.assetUnit, symbol: currencies[0].symbol, verdict: "not_found", kind: "payment", checks: [], payment: null, deposit: null, invoice: null, block: null, at: null, approvedBy: [] };

  const [tx] = await post<KoiosTx[]>("/tx_info", {
    _tx_hashes: [txHash],
    _inputs: true,
    _assets: true,
    _metadata: true,
    _withdrawals: true,
    _scripts: true,
  });
  if (!tx) return { ...empty, checks: [{ id: "found", label: "The transaction was not found on the network", state: "fail" }] };

  const checks: Check[] = [];
  const add = (id: string, label: string, state: CheckState, detail?: string) => checks.push({ id, label, state, detail });

  add("found", "The transaction is on the Cardano network", "pass", `block ${tx.block_height}, ${new Date(tx.tx_timestamp * 1000).toUTCString()}`);

  // A deposit into the wallet names a payment request instead of an invoice receipt.
  const dep = tx.metadata?.["7771"] as { id?: string; ref?: string } | undefined;
  if (dep && typeof dep.id === "string") {
    const honest = await noteIsHonest(tx.inputs.map((i) => ({ address: addr(i) })), ctx.walletAddress, dep.id, ctx.accountOf);
    return verifyDeposit(tx, dep as { id: string; ref?: string }, honest, ctx, checks, add);
  }

  // 1. It spent from the desk's wallet.
  const walletIn = tx.inputs.find((i) => addr(i) === ctx.walletAddress);
  add(
    "wallet",
    walletIn ? "Paid out of the desk's wallet" : "This transaction did not spend from the desk's wallet",
    walletIn ? "pass" : "fail",
    short(ctx.walletAddress, 14, 8),
  );

  // 2. Every rule the wallet listed ran, and passed.
  let ruleHashes: string[] = [];
  if (walletIn?.tx_hash !== undefined) {
    try {
      const [u] = await post<{ inline_datum?: { bytes?: string | null } | null }[]>("/utxo_info", {
        _utxo_refs: [`${walletIn.tx_hash}#${walletIn.tx_index}`],
        _extended: true,
      });
      const bytes = u?.inline_datum?.bytes;
      if (bytes) {
        ruleHashes = datumSpenderHashes({ input: { txHash: walletIn.tx_hash, outputIndex: walletIn.tx_index ?? 0 }, output: { address: ctx.walletAddress, amount: [], plutusData: bytes } } as never);
      }
    } catch {
      // reported below
    }
  }
  if (ruleHashes.length === 0) {
    add("rules", "Could not read which rules the wallet listed", walletIn ? "fail" : "info");
  } else {
    const withdrawn = new Set((tx.withdrawals ?? []).map((w) => w.stake_addr));
    const valid = new Map((tx.plutus_contracts ?? []).map((c) => [c.script_hash, c.valid_contract]));
    const missing = ruleHashes.filter((h) => !withdrawn.has(buildRewardAddress(ctx.networkId, h, CredentialType.ScriptHash).toAddress().toBech32()));
    const failed = ruleHashes.filter((h) => valid.get(h) === false);
    const names = ruleHashes.map((h) => ctx.ruleNames[h] ?? `a rule (${short(h, 6, 4)})`);
    add(
      "rules",
      missing.length === 0 && failed.length === 0
        ? `All ${ruleHashes.length} of the wallet's rules ran and passed`
        : `Some of the wallet's rules did not run or did not pass`,
      missing.length === 0 && failed.length === 0 ? "pass" : "fail",
      names.join(", "),
    );
  }

  // 3. Who was paid and how much, and the treasury fee. A payment moves one of the desk's currencies.
  const moved = currencies.filter((c) => tx.outputs.some((o) => addr(o) !== ctx.walletAddress && qty(o, c.unit) > 0n));
  const { unit, symbol } = moved[0] ?? currencies[0];
  if (moved.length > 1) add("currency", `More than one currency left the wallet: ${moved.map((c) => c.symbol).join(" and ")}`, "fail");
  const toTreasury = tx.outputs.filter((o) => addr(o) === ctx.treasuryAddress);
  const fee = toTreasury.reduce((n, o) => n + qty(o, unit), 0n);
  const payees = tx.outputs.filter((o) => addr(o) !== ctx.walletAddress && addr(o) !== ctx.treasuryAddress && qty(o, unit) > 0n);
  let payment: VerifyResult["payment"] = null;
  if (payees.length === 0) {
    add("payee", "No supplier received the payment asset", "fail");
  } else {
    // One receipt can cover a batch: several suppliers paid by the one approved transaction.
    const paid = payees.map((o) => ({ address: addr(o), amount: qty(o, unit) }));
    const amount = paid.reduce((n, p) => n + p.amount, 0n);
    payment = { supplier: paid[0].address, amount, fee, total: amount + fee, payees: paid };
    if (paid.length === 1) add("payee", `The supplier received ${units(amount)} ${symbol}`, "pass", short(paid[0].address, 14, 8));
    else add("payee", `${paid.length} supplier payments, ${units(amount)} ${symbol} in all`, "pass", paid.map((p) => `${short(p.address, 14, 8)} ${units(p.amount)}`).join(", "));
    const unlisted = paid.filter((p) => !ctx.knownSuppliers.includes(p.address)).length;
    const one = paid.length === 1;
    add(
      "supplier",
      unlisted === 0
        ? one
          ? "The supplier is on the desk's approved list"
          : "Every payee is on the desk's approved list"
        : one
          ? "The supplier is not on the list recorded at set-up"
          : `${unlisted} of the payees are not on the list recorded at set-up`,
      unlisted === 0 ? "pass" : "info",
      unlisted === 0 ? undefined : "The list can be changed later; the wallet's own allow-list rule is what enforced it.",
    );
    const expected = (amount * BigInt(ctx.feeBps)) / 10_000n;
    const monthly = BigInt(ctx.monthlyFee ?? 0);
    const charged = monthly > 0n && fee === expected + monthly;
    const right = (fee === expected || charged) && toTreasury.length > 0;
    add(
      "fee",
      right
        ? charged
          ? `The Mensa fee of ${units(fee)} ${symbol} is ${ctx.feeBps / 100}% plus the monthly charge of ${units(monthly)} and went to the treasury`
          : `The Mensa fee of ${units(fee)} ${symbol} is exactly ${ctx.feeBps / 100}% and went to the treasury`
        : `The Mensa fee is ${units(fee)} ${symbol}, expected ${units(expected)}`,
      right ? "pass" : "fail",
    );
  }

  // 4. Whose signatures are on it.
  let approvedBy: string[] = [];
  try {
    const [row] = await post<{ cbor: string }[]>("/tx_cbor", { _tx_hashes: [txHash] });
    if (!row?.cbor) throw new Error("no transaction bytes");
    const signed = await signedKeyHashes(row.cbor);
    // The team can have changed since, so read the one this transaction was checked
    // against: the Settings output it referenced.
    const { approvers, threshold } = teamIn(tx, ctx);
    approvedBy = approvers.filter((k) => signed.includes(k));
    const ok = approvedBy.length >= threshold;
    add(
      "approvals",
      ok
        ? `Approved by ${approvedBy.length} of the ${approvers.length} approvers`
        : `Only ${approvedBy.length} of the ${approvers.length} approvers signed; ${threshold} are needed`,
      ok ? "pass" : "fail",
    );
  } catch (e) {
    add("approvals", "Could not read the signatures on the transaction", "fail", e instanceof Error ? e.message : undefined);
  }

  // 5. The invoice receipt.
  const meta = tx.metadata?.[String(ctx.receiptLabel)];
  const invoice = meta ? { id: meta.id ?? null, hash: meta.hash ?? null } : null;
  if (!invoice) add("invoice", "No invoice receipt is recorded with this payment", opts.expectInvoiceHash ? "fail" : "info");
  else if (opts.expectInvoiceHash) {
    const ok = (invoice.hash ?? "").toLowerCase() === opts.expectInvoiceHash.toLowerCase();
    add("invoice", ok ? "The invoice file matches the receipt recorded with this payment" : "The invoice file does NOT match the receipt recorded with this payment", ok ? "pass" : "fail", invoice.id ?? undefined);
  } else add("invoice", `Invoice ${invoice.id ?? ""} is recorded with the payment`.replace("  ", " "), "info", invoice.hash ? `fingerprint ${short(invoice.hash, 12, 8)}` : undefined);

  return {
    txHash,
    verdict: checks.every((c) => c.state !== "fail") ? "verified" : "failed",
    kind: "payment",
    checks,
    payment,
    unit,
    symbol,
    deposit: null,
    invoice,
    block: tx.block_height,
    at: tx.tx_timestamp,
    approvedBy,
  };
}

export type PaymentReceiptFile = {
  type: "mensa-payment-receipt";
  version: 1;
  kind: "payment" | "deposit";
  verdict: VerifyResult["verdict"];
  network: string;
  transaction: string;
  block: number | null;
  paidAt: string | null;
  wallet: string;
  supplier: string | null;
  /** Every payee of a batch payment; absent when one supplier was paid. */
  payees?: { address: string; amount: string }[];
  asset: string;
  amount: string | null;
  mensaFee: string | null;
  invoice: { id: string | null; fingerprintSha256: string | null } | null;
  deposit: { amount: string; requestId: string; reference: string | null } | null;
  approvedByKeyHashes: string[];
  checks: { label: string; result: CheckState; detail?: string }[];
  recheck: string;
};

/**
 * A self-contained record of a verified payment, to hand to an auditor. It is a
 * snapshot of what the check found; the chain stays the authority, and the
 * `recheck` line says how to repeat the check without Mensa.
 */
export function receiptFile(r: VerifyResult, ctx: VerifyContext, network = "cardano-preprod"): PaymentReceiptFile {
  return {
    type: "mensa-payment-receipt",
    version: 1,
    kind: r.kind,
    verdict: r.verdict,
    network,
    transaction: r.txHash,
    block: r.block,
    paidAt: r.at ? new Date(r.at * 1000).toISOString() : null,
    wallet: ctx.walletAddress,
    supplier: r.payment?.supplier ?? null,
    ...(r.payment && r.payment.payees.length > 1 ? { payees: r.payment.payees.map((p) => ({ address: p.address, amount: p.amount.toString() })) } : {}),
    asset: r.unit,
    amount: r.payment ? r.payment.amount.toString() : null,
    mensaFee: r.payment ? r.payment.fee.toString() : null,
    invoice: r.invoice ? { id: r.invoice.id, fingerprintSha256: r.invoice.hash } : null,
    deposit: r.deposit ? { amount: r.deposit.amount.toString(), requestId: r.deposit.requestId, reference: r.deposit.reference } : null,
    approvedByKeyHashes: r.approvedBy,
    checks: r.checks.map((c) => ({ label: c.label, result: c.state, ...(c.detail ? { detail: c.detail } : {}) })),
    recheck: `npm run verify -- ${r.txHash}   (in off-chain/ of the Mensa repository), or look the transaction up on any Cardano preprod explorer; amounts are in the asset's smallest unit (6 decimals).`,
  };
}

function verifyDeposit(
  tx: KoiosTx,
  dep: { id: string; ref?: string },
  honest: boolean,
  ctx: VerifyContext,
  checks: Check[],
  add: (id: string, label: string, state: CheckState, detail?: string) => void,
): VerifyResult {
  const of = (xs: Io[]) => xs.filter((x) => addr(x) === ctx.walletAddress);
  const currencies = ctx.currencies ?? [{ unit: ctx.assetUnit, symbol: "USDCx" }];
  const gainOf = (u: string) => of(tx.outputs).reduce((n, x) => n + qty(x, u), 0n) - of(tx.inputs).reduce((n, x) => n + qty(x, u), 0n);
  const { unit, symbol } = currencies.find((c) => gainOf(c.unit) > 0n) ?? currencies[0];
  const walletIn = of(tx.inputs)[0];
  const walletOut = of(tx.outputs)[0];
  const gained = gainOf(unit);
  const atTreasury = (xs: Io[]) => xs.filter((x) => addr(x) === ctx.treasuryAddress).reduce((n, x) => n + qty(x, unit), 0n);
  const taken = atTreasury(tx.outputs) - atTreasury(tx.inputs);
  const fee = taken > 0n ? taken : 0n;
  add("wallet", walletIn && walletOut ? "The desk's wallet received money in this transaction" : "This transaction did not deposit into the desk's wallet", walletIn && walletOut ? "pass" : "fail", short(ctx.walletAddress, 14, 8));
  add("gain", gained > 0n ? `The wallet gained ${units(gained)} ${symbol}` : "The wallet did not gain any of its currencies", gained > 0n ? "pass" : "fail");
  // Nothing left the wallet, and its rules and spending counters are exactly as they were.
  // Equal datum hashes mean equal datums: same rules, same spending counters.
  const sameDatum = Boolean(walletIn?.datum_hash && walletIn.datum_hash === walletOut?.datum_hash);
  add("datum", sameDatum ? "The wallet's rules and spending counters were left exactly as they were" : "Could not confirm that the wallet's rules and counters are unchanged", sameDatum ? "pass" : "fail");
  if (fee > 0n) add("fee", `Mensa collection fee of ${units(fee)} ${symbol}, out of ${units(gained + fee)} sent`, "info");
  add(
    "request",
    honest
      ? `Settles payment request ${dep.id.slice(0, 8)}${dep.ref ? ` (${dep.ref})` : ""}`
      : "Its note names an order, but the money came from a different contract address, so it settles no order",
    "info",
  );
  return {
    txHash: tx.tx_hash,
    verdict: checks.every((c) => c.state !== "fail") ? "verified" : "failed",
    kind: "deposit",
    checks,
    payment: null,
    unit,
    symbol,
    deposit: { amount: gained + fee, requestId: honest ? dep.id : "", reference: honest ? (dep.ref ?? null) : null },
    invoice: null,
    block: tx.block_height,
    at: tx.tx_timestamp,
    approvedBy: [],
  };
}
