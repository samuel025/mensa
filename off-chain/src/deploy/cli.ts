import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { BlockfrostProvider, KoiosProvider, MeshTxBuilder, MeshWallet, TxBuilder } from "@meshsdk/core";

type Provider = BlockfrostProvider | KoiosProvider;

import { COLLECTION_FEE_BPS } from "../collectionFee.js";
import { BUSINESS_PLAN } from "../plan.js";
import { buildDeposit, buildPayment } from "./build.js";
import { runDeploy, waitForTx, type Account, type DeployState } from "./deploy.js";
import { currenciesOf, type DeploymentRecord } from "./record.js";
import { FUNDING_ADA, loadOrCreateKeys, ROLES, type Role } from "./keys.js";

// Preprod deployment tool.
//
//   npm run preprod:wallets   create the deploy keys and print their addresses
//   npm run preprod:status    show each address's balance against what it needs
//   npm run preprod:distribute  split the admin's funds across the other roles
//   npm run preprod:deploy    deploy the desk and write deployments/preprod.json
//
// No key needed (Koios). Optional: DEMETER_API_KEY or KOIOS_TOKEN in off-chain/.env.local.

for (const f of ["../.env", ".env.local", ".env"]) if (existsSync(f)) loadDotenv({ path: f, override: false });

const KEYS = "deploy/keys.preprod.json";
// DESK=<name> works on a further desk beside the demo one, with its own state, record and payment log.
const DESK = (process.env.DESK ?? "").trim();
const SUFFIX = DESK ? `-${DESK}` : "";
const STATE = `deploy/state.preprod${SUFFIX}.json`;
const RECORD = `../deployments/preprod${SUFFIX}.json`;

// Koios needs no key on preprod (public, rate-limited). With DEMETER_API_KEY set,
// Demeter's Blockfrost-compatible endpoint is used instead.
function provider(): Provider {
  const demeter = (process.env.DEMETER_API_KEY ?? "").trim();
  if (demeter) return new BlockfrostProvider(`https://${demeter}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`);
  const token = (process.env.KOIOS_TOKEN ?? "").trim();
  if (token) return new KoiosProvider("preprod", token);
  // Mesh sends "Authorization: Bearer undefined" when built from a URL, and Koios
  // answers that with 403. Drop the header so the public tier is used.
  const koios = new KoiosProvider("https://preprod.koios.rest/api/v1");
  const http = (koios as unknown as { _axiosInstance: { interceptors: { request: { use(f: (c: { headers: { delete(k: string): void } }) => unknown): void } } } })._axiosInstance;
  http.interceptors.request.use((c) => {
    c.headers.delete("Authorization");
    return c;
  });
  return koios;
}

async function accounts(p: Provider): Promise<Record<Role, Account>> {
  const { keys } = loadOrCreateKeys(KEYS);
  const out = {} as Record<Role, Account>;
  for (const role of ROLES) {
    const wallet = new MeshWallet({ networkId: 0, fetcher: p, submitter: p, key: { type: "mnemonic", words: keys[role] } });
    await wallet.init();
    const address = await wallet.getChangeAddress();
    const { deserializeAddress } = await import("@meshsdk/core");
    out[role] = { wallet, address, keyHash: deserializeAddress(address).pubKeyHash };
  }
  return out;
}

const ada = (lovelace: bigint) => (Number(lovelace) / 1e6).toFixed(2);
const balance = async (p: Provider, a: Account) =>
  (await p.fetchAddressUTxOs(a.address)).flatMap((u) => u.output.amount).filter((x) => x.unit === "lovelace").reduce((n, x) => n + BigInt(x.quantity), 0n);

async function wallets() {
  const { keys, created } = loadOrCreateKeys(KEYS);
  console.log(created ? `Created ${KEYS} (git-ignored; holds the recovery phrases, never share it).` : `Using ${KEYS}.`);
  console.log("\nFund these addresses from the Cardano preprod faucet (https://docs.cardano.org/cardano-testnets/tools/faucet):\n");
  for (const role of ROLES) {
    const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: keys[role] } });
    await w.init();
    const need = FUNDING_ADA[role];
    console.log(`${role.padEnd(10)} ${need ? `needs ${String(need).padStart(3)} tADA` : "needs nothing    "}  ${await w.getChangeAddress()}`);
  }
  console.log("\nThe approvers can be imported into a browser wallet from their recovery phrases in the key file, to sign in the app.");
}

async function status() {
  const p = provider();
  const acc = await accounts(p);
  let ready = true;
  for (const role of ROLES) {
    const have = await balance(p, acc[role]);
    const need = FUNDING_ADA[role];
    const ok = have >= BigInt(need) * 1_000_000n;
    if (!ok) ready = false;
    console.log(`${ok ? "ok " : "LOW"} ${role.padEnd(10)} ${ada(have).padStart(10)} tADA  (needs ${need})`);
  }
  console.log(ready ? "\nReady to deploy." : "\nFund the addresses marked LOW, then run this again.");
  return ready;
}

// Splits the admin's balance across the other funded roles, so one faucet
// request is enough. Sends only to the addresses in the key file.
async function distribute() {
  const p = provider();
  const acc = await accounts(p);
  const targets = ROLES.filter((r) => r !== "admin" && FUNDING_ADA[r] > 0);
  const todo: Role[] = [];
  for (const r of targets) if ((await balance(p, acc[r])) < BigInt(FUNDING_ADA[r]) * 1_000_000n) todo.push(r);
  if (todo.length === 0) return console.log("Every role already has its share.");
  const need = todo.reduce((n, r) => n + FUNDING_ADA[r], 0) + 200;
  const have = Number(await balance(p, acc.admin)) / 1e6;
  if (have < need) throw new Error(`admin holds ${have} tADA but needs ${need} to fund ${todo.join(", ")} and keep its own 200`);
  const tx = new MeshTxBuilder({ fetcher: p, submitter: p });
  for (const r of todo) tx.txOut(acc[r].address, [{ unit: "lovelace", quantity: String(FUNDING_ADA[r] * 1_000_000) }]);
  const built = await tx.changeAddress(acc.admin.address).selectUtxosFrom(await acc.admin.wallet.getUtxos()).complete();
  const hash = await acc.admin.wallet.submitTx(await acc.admin.wallet.signTx(built, true));
  console.log(`Sent ${todo.map((r) => `${FUNDING_ADA[r]} to ${r}`).join(", ")}\ntx ${hash}`);
}

async function deploy() {
  const p = provider();
  if (!(await status())) throw new Error("not enough funds yet");
  const acc = await accounts(p);
  const asset = process.env.PAYMENT_ASSET?.trim(); // "policyId.assetNameHex", otherwise a mock token is minted
  const second = process.env.SECOND_CURRENCY?.trim();
  // PLAN=business makes a desk on the Business plan: the lower fee and a monthly charge.
  const business = process.env.PLAN?.trim() === "business";
  const state: DeployState = existsSync(STATE) ? (JSON.parse(readFileSync(STATE, "utf8")) as DeployState) : {};
  const record = await runDeploy({
    network: "preprod",
    networkId: 0,
    provider: p,
    build: async (payer, parts, utxos) => {
      const { tx } = await new TxBuilder({ network: "preprod", provider: p }).build(parts, {
        payer: { changeAddress: payer.address, utxos: utxos ?? (await payer.wallet.getUtxos()) },
      });
      return tx;
    },
    txServices: { fetcher: p, submitter: p },
    accounts: {
      admin: acc.admin,
      approvers: [acc.approver1, acc.approver2, acc.approver3],
      requester: acc.requester,
      treasury: acc.treasury,
      suppliers: [acc.supplier],
      refHolder: acc.refHolder,
    },
    threshold: 2,
    asset: asset ? { policy: asset.split(".")[0], name: asset.split(".")[1] ?? "" } : undefined,
    // SECOND_CURRENCY=<name> gives the desk a second currency, a mock token of that name.
    ...(second ? { moreCurrencies: [{ mockName: second, capUnits: 400 * 1_000_000, depositUnits: 1_000 * 1_000_000 }] } : {}),
    params: {
      tokenCapUnits: 500 * 1_000_000,
      tokenCapIntervalMs: 24 * 3_600_000,
      adaCapLovelace: 50_000_000,
      maxFeeLovelace: 3_000_000,
      feeBps: business ? BUSINESS_PLAN.feeBps : 50,
      ...(business ? { monthly: { ...BUSINESS_PLAN.monthly } } : {}),
      collectionBps: COLLECTION_FEE_BPS,
      applyDelayMs: 3_600_000,
      // A mock token is minted in any amount; an existing one is limited to what the admin holds (DEPOSIT_USDCX).
      depositUnits: Math.round(Number(process.env.DEPOSIT_USDCX ?? (asset ? 0 : 1_000)) * 1_000_000),
      depositLovelace: 100_000_000n,
    },
    state,
    save: (s) => {
      mkdirSync("deploy", { recursive: true });
      writeFileSync(STATE, JSON.stringify(s, null, 2));
    },
    log: (m) => console.log(`• ${m}`),
  });
  // Reusing the demo desk's token keeps its label: it is our mock, not an issuer's.
  const demo = DESK && existsSync("../deployments/preprod.json") ? (JSON.parse(readFileSync("../deployments/preprod.json", "utf8")) as DeploymentRecord) : null;
  if (demo && demo.asset.unit === record.asset.unit) record.asset.mock = demo.asset.mock;
  mkdirSync("../deployments", { recursive: true });
  writeFileSync(RECORD, JSON.stringify(record, null, 2) + "\n");
  console.log(`\nDeployed. Record written to ${RECORD.slice(3)}`);
  console.log("\nFor frontend/.env.local:");
  console.log(`VITE_WALLET_ADDRESS=${record.wallet.address}`);
  console.log(`VITE_TREASURY_ADDRESS=${record.roles.treasury.address}`);
  console.log(`VITE_ASSET_UNIT=${record.asset.unit}`);
  console.log(`VITE_FEE_BPS=${record.desk.config.feeBps}`);
}

// Pays a supplier from the deployed desk, built from the record alone and signed
// by approvers 1 and 2. `accept` is a valid payment; `nofee` and `stranger` are
// ones the desk must refuse. A refusal happens when the transaction's scripts
// are evaluated, before anything is submitted, so it has no transaction hash.
const PAYMENTS = `../deployments/preprod${SUFFIX}-payments.json`;
type Kind = "accept" | "nofee" | "stranger";

async function pay(kind: Kind, amountUnits: number) {
  const p = provider();
  const acc = await accounts(p);
  const record = JSON.parse(readFileSync(RECORD, "utf8")) as DeploymentRecord;
  // CURRENCY=<symbol> pays in another of the desk's currencies.
  const wanted = process.env.CURRENCY?.trim();
  const currency = wanted ? currenciesOf(record).find((c) => c.symbol === wanted) : currenciesOf(record)[0];
  if (!currency) throw new Error(`this desk does not hold ${wanted}`);
  const supplier = kind === "stranger" ? acc.refHolder.address : record.roles.suppliers[0].address;
  const invoiceId = `INV-PREPROD-${kind.toUpperCase()}-${Date.now().toString(36)}`;
  // `nofee` is the same payment with the fee left out: the desk's scripts are
  // unchanged, only the payment is built with a 0 bps fee.
  const used = record;
  const payer = acc.approver1;
  let built;
  try {
    built = await buildPayment({
      record: used,
      feeBpsOverride: kind === "nofee" ? 0 : undefined,
      provider: p as never,
      supplierAddress: supplier,
      unit: currency.unit,
      amount: amountUnits * 1_000_000,
      invoiceHash: createHash("sha256").update(invoiceId).digest("hex"), // stands in for the invoice file
      invoiceId,
      signers: [acc.approver1.keyHash, acc.approver2.keyHash],
      payer: { address: payer.address, utxos: await payer.wallet.getUtxos() },
      windowMs: 15 * 60_000,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!msg.includes("script evaluation failed")) throw e; // an outage is not a refusal
    const names = Object.entries(record.desk.hashes).filter(([, h]) => msg.includes(h)).map(([n]) => n);
    console.log(`REFUSED (${kind}) before submission. Rule named in the error: ${names.join(", ") || "none matched"}`);
    console.log(msg.split("\n")[0].slice(0, 300));
    return;
  }
  if (kind !== "accept") throw new Error(`the ${kind} payment was NOT refused; this is a bug`);
  let signed = built.tx;
  for (const a of [acc.approver1, acc.approver2]) signed = await a.wallet.signTx(signed, true);
  const hash = await payer.wallet.submitTx(signed);
  console.log(`submitted ${hash}; waiting for it to land`);
  await waitForTx(p, hash);
  const log = existsSync(PAYMENTS) ? (JSON.parse(readFileSync(PAYMENTS, "utf8")) as unknown[]) : [];
  log.push({ at: new Date().toISOString(), invoiceId, supplier, currency: currency.symbol, amount: amountUnits, fee: built.fee / 1e6, txHash: hash });
  writeFileSync(PAYMENTS, JSON.stringify(log, null, 2) + "\n");
  console.log(`paid ${amountUnits} ${currency.symbol} to ${supplier} plus ${built.fee / 1e6} fee to the treasury\ntx ${hash}`);
}

// Give a test wallet some mock USDCx and test ADA from the admin, so a person can try the pay page.
//   npm run preprod:fund -- <address> <usdcx> [ada]
async function fund(address: string, units: number, adaAmount: number) {
  if (!/^addr_test1[0-9a-z]{50,}$/.test(address)) throw new Error("pass a preprod address (addr_test1…)");
  const p = provider();
  const acc = await accounts(p);
  const record = JSON.parse(readFileSync(RECORD, "utf8")) as DeploymentRecord;
  const tx = new MeshTxBuilder({ fetcher: p, submitter: p });
  tx.txOut(address, [
    { unit: "lovelace", quantity: String(adaAmount * 1_000_000) },
    ...(units > 0 ? [{ unit: record.asset.unit, quantity: String(Math.round(units * 1_000_000)) }] : []),
  ]);
  const built = await tx.changeAddress(acc.admin.address).selectUtxosFrom(await acc.admin.wallet.getUtxos()).complete();
  const hash = await acc.admin.wallet.submitTx(await acc.admin.wallet.signTx(built, true));
  console.log(`Sent ${units} USDCx and ${adaAmount} tADA to ${address}\ntx ${hash}`);
}

// Money in, as a customer would send it: the supplier test account (which holds
// USDCx and none of the desk's keys) deposits into the desk against a payment request.
//   npm run preprod:deposit -- <units> <request id> <invoice number>
async function deposit(units: number, requestId: string, reference: string) {
  const p = provider();
  const acc = await accounts(p);
  const record = JSON.parse(readFileSync(RECORD, "utf8")) as DeploymentRecord;
  const payer = acc.supplier;
  const wanted = process.env.CURRENCY?.trim();
  const currency = wanted ? currenciesOf(record).find((c) => c.symbol === wanted) : currenciesOf(record)[0];
  if (!currency) throw new Error(`this desk does not hold ${wanted}`);
  const { tx } = await buildDeposit({
    record,
    provider: p as never,
    unit: currency.unit,
    amount: BigInt(Math.round(units * 1_000_000)),
    requestId,
    reference,
    payer: { address: payer.address, utxos: await payer.wallet.getUtxos() },
  });
  const hash = await payer.wallet.submitTx(await payer.wallet.signTx(tx, false));
  console.log(`submitted ${hash}; waiting for it to land`);
  await waitForTx(p, hash);
  console.log(`deposited ${units} ${currency.symbol} into the desk for request ${requestId} (${reference})\ntx ${hash}`);
}

const cmd = process.argv[2];
if (cmd === "fund") {
  fund(process.argv[3], Number(process.argv[4] ?? 100), Number(process.argv[5] ?? 20)).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
} else if (cmd === "deposit") {
  deposit(Number(process.argv[3]), process.argv[4], process.argv[5] ?? "INV").catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
} else if (cmd === "pay") {
  pay((process.argv[3] ?? "accept") as Kind, Number(process.argv[4] ?? 100)).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
} else {
const run = { wallets, status, distribute, deploy }[cmd as "wallets"];
if (!run) {
  console.log("usage: tsx src/deploy/cli.ts wallets | status | distribute | deploy");
  process.exit(1);
}
run().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
}
