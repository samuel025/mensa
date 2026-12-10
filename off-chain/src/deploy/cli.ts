import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { BlockfrostProvider, KoiosProvider, MeshWallet, TxBuilder } from "@meshsdk/core";

type Provider = BlockfrostProvider | KoiosProvider;

import { runDeploy, type Account, type DeployState } from "./deploy.js";
import { FUNDING_ADA, loadOrCreateKeys, ROLES, type Role } from "./keys.js";

// Preprod deployment tool.
//
//   npm run preprod:wallets   create the deploy keys and print their addresses
//   npm run preprod:status    show each address's balance against what it needs
//   npm run preprod:deploy    deploy the desk and write deployments/preprod.json
//
// No key needed (Koios). Optional: DEMETER_API_KEY or KOIOS_TOKEN in off-chain/.env.local.

for (const f of ["../.env", ".env.local", ".env"]) if (existsSync(f)) loadDotenv({ path: f, override: false });

const KEYS = "deploy/keys.preprod.json";
const STATE = "deploy/state.preprod.json";
const RECORD = "../deployments/preprod.json";

// Koios needs no key on preprod (public, rate-limited). With DEMETER_API_KEY set,
// Demeter's Blockfrost-compatible endpoint is used instead.
function provider(): Provider {
  const demeter = (process.env.DEMETER_API_KEY ?? "").trim();
  if (demeter) return new BlockfrostProvider(`https://${demeter}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`);
  const token = (process.env.KOIOS_TOKEN ?? "").trim();
  return token ? new KoiosProvider("preprod", token) : new KoiosProvider("https://preprod.koios.rest/api/v1");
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

async function deploy() {
  const p = provider();
  if (!(await status())) throw new Error("not enough funds yet");
  const acc = await accounts(p);
  const asset = process.env.PAYMENT_ASSET?.trim(); // "policyId.assetNameHex", otherwise a mock token is minted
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
    params: {
      tokenCapUnits: 500 * 1_000_000,
      tokenCapIntervalMs: 24 * 3_600_000,
      adaCapLovelace: 50_000_000,
      maxFeeLovelace: 3_000_000,
      feeBps: 50,
      applyDelayMs: 3_600_000,
      depositUnits: 1_000 * 1_000_000,
      depositLovelace: 100_000_000n,
    },
    state,
    save: (s) => {
      mkdirSync("deploy", { recursive: true });
      writeFileSync(STATE, JSON.stringify(s, null, 2));
    },
    log: (m) => console.log(`• ${m}`),
  });
  mkdirSync("../deployments", { recursive: true });
  writeFileSync(RECORD, JSON.stringify(record, null, 2) + "\n");
  console.log(`\nDeployed. Record written to deployments/preprod.json`);
  console.log("\nFor frontend/.env.local:");
  console.log(`VITE_WALLET_ADDRESS=${record.wallet.address}`);
  console.log(`VITE_TREASURY_ADDRESS=${record.roles.treasury.address}`);
  console.log(`VITE_ASSET_UNIT=${record.asset.unit}`);
  console.log("VITE_FEE_BPS=50");
}

const cmd = process.argv[2];
const run = { wallets, status, deploy }[cmd as "wallets"];
if (!run) {
  console.log("usage: tsx src/deploy/cli.ts wallets | status | deploy");
  process.exit(1);
}
run().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
