import { config } from "dotenv";

import { readFileSync } from "node:fs";
import { createServer } from "node:http";

import { createApp } from "./app.js";
import { Store } from "./db.js";
import { meshSignatures } from "./signatures.js";
import { meshRelayer, startRelayer } from "./relayer.js";
import { teamReader } from "./teamOnChain.js";
import { koiosView, startWatcher } from "./webhooks.js";

// Entry point: `npm run server`. Configuration comes from the environment:
//   PORT     (default 8787)
//   DATABASE_URL  a Postgres connection string (for example Neon's); when set, data survives restarts
//   DB_PATH  (default ./mensa.sqlite) the SQLite file used when DATABASE_URL is not set
//   KOIOS_URL    base URL the chain pass-through forwards to (default public preprod Koios)
//   KOIOS_TOKEN  optional Koios token, added server-side to forwarded reads
// For local runs: the relayer's words live in this git-ignored file. A hosted server sets them itself.
config({ path: ".env.local" });
const port = Number(process.env.PORT ?? 8787);
const store = process.env.DATABASE_URL ? await Store.postgres(process.env.DATABASE_URL) : Store.sqlite(process.env.DB_PATH ?? "./mensa.sqlite");
console.log(process.env.DATABASE_URL ? "storing data in Postgres" : "storing data in a local SQLite file");
/** The demo desk that ships with the repository, if it is there. */
function demoRecord() {
  try {
    return JSON.parse(readFileSync(new URL("../../../deployments/preprod.json", import.meta.url), "utf8"));
  } catch {
    return undefined;
  }
}
// Only ever on for local development: it lets a webhook point at this machine.
const allowLocalWebhooks = process.env.WEBHOOK_ALLOW_LOCAL === "1";
const chain = koiosView(process.env.KOIOS_URL || undefined, process.env.KOIOS_TOKEN || undefined);
const recordOf = async (wallet: string) => {
  const demo = demoRecord();
  return ((await store.getDeployment(wallet))?.record as ReturnType<typeof demoRecord>) ?? (demo?.wallet?.address === wallet ? demo : undefined);
};
startWatcher({ store, allowLocal: allowLocalWebhooks, chain, recordOf });

// Optional: with RELAYER_MNEMONIC set, the server collects virtual accounts by itself.
let relayerAddress: string | null = null;
let faucet: ((to: string) => Promise<string>) | undefined;
const words = process.env.RELAYER_MNEMONIC?.trim().split(/\s+/);
if (words && words.length >= 15) {
  try {
    const relayer = await meshRelayer(words, process.env.KOIOS_TOKEN || undefined);
    relayerAddress = relayer.address;
    startRelayer({ store, chain, recordOf, relayer });
    const asset = demoRecord()?.asset;
    if (asset?.mock) faucet = (to) => relayer.give(to, asset.unit);
    console.log(`relayer on: ${relayer.address} (keep a little ADA there for fees)`);
  } catch {
    // Never print the cause: it could carry the words.
    console.error("relayer off: RELAYER_MNEMONIC could not be used");
  }
}
const handler = createApp({
  allowLocalWebhooks,
  relayerAddress,
  faucet,
  store,
  signatures: meshSignatures,
  chainUpstream: process.env.KOIOS_URL || undefined,
  chainToken: process.env.KOIOS_TOKEN || undefined,
  teamOf: teamReader(process.env.KOIOS_URL || undefined, process.env.KOIOS_TOKEN || undefined),
  demoRecord: demoRecord(),
  signIn: true,
});

createServer((req, res) => void handler(req, res)).listen(port, () => {
  console.log(`mensa backend listening on http://localhost:${port}`);
});
