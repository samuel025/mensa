import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";

import { MeshWallet } from "@meshsdk/core";

// `npm run relayer:new`: make the relayer's wallet. The recovery words go only
// into the git-ignored .env.local, never to the screen; only the address is shown.

const file = ".env.local";
const current = existsSync(file) ? readFileSync(file, "utf8") : "";
let words = /^RELAYER_MNEMONIC="?([a-z ]+)"?$/m.exec(current)?.[1];
if (!words) {
  words = (MeshWallet.brew() as string[]).join(" ");
  writeFileSync(file, `${current}${current && !current.endsWith("\n") ? "\n" : ""}RELAYER_MNEMONIC="${words}"\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  console.log(`A new relayer wallet was written to ${file} (git-ignored).`);
}
const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: words.split(" ") } });
await wallet.init();
console.log(`Relayer address (send it a little test ADA):\n${await wallet.getChangeAddress()}`);
