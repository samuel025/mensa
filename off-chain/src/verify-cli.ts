import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import { contextFromRecord, verifyPayment } from "./verify.js";

// mensa verify <transaction-id> [--record deployments/preprod.json] [--invoice file] [--koios url]
//
// Checks a payment from the chain alone: no Mensa backend, no database. Reads the
// transaction and the wallet output it spent from a Koios index and reports what
// the chain recorded. Exit code 0 only when every check passes.

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const tx = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
if (!tx || !/^[0-9a-f]{64}$/i.test(tx)) {
  console.error("usage: npm run verify -- <transaction-id> [--record path] [--invoice file] [--koios url]");
  process.exit(2);
}
const recordPath = flag("record") ?? ["../deployments/preprod.json", "deployments/preprod.json"].find(existsSync);
if (!recordPath || !existsSync(recordPath)) {
  console.error("No deployment record found. Pass --record <path to deployments/preprod.json>.");
  process.exit(2);
}
const record = JSON.parse(readFileSync(recordPath, "utf8"));
const invoice = flag("invoice");
const expectInvoiceHash = invoice ? createHash("sha256").update(readFileSync(invoice)).digest("hex") : undefined;

const mark = { pass: "✓", fail: "✗", info: "•" } as const;
const result = await verifyPayment(tx.toLowerCase(), contextFromRecord(record), {
  baseUrl: flag("koios") ?? process.env.KOIOS_URL ?? "https://preprod.koios.rest/api/v1",
  token: process.env.KOIOS_TOKEN || undefined,
  expectInvoiceHash,
});
console.log(`\nTransaction ${result.txHash}`);
for (const c of result.checks) console.log(`  ${mark[c.state]} ${c.label}${c.detail ? `\n      ${c.detail}` : ""}`);
console.log(`\n${result.verdict === "verified" ? "VERIFIED" : result.verdict === "not_found" ? "NOT FOUND" : "FAILED"}\n`);
process.exit(result.verdict === "verified" ? 0 : 1);
