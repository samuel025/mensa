import { createServer } from "node:http";

import { createApp } from "./app.js";
import { Store } from "./db.js";
import { meshSignatures } from "./signatures.js";

// Entry point: `npm run server`. Configuration comes from the environment:
//   PORT     (default 8787)
//   DB_PATH  (default ./mensa.sqlite)
//   KOIOS_URL    base URL the chain pass-through forwards to (default public preprod Koios)
//   KOIOS_TOKEN  optional Koios token, added server-side to forwarded reads
const port = Number(process.env.PORT ?? 8787);
const store = new Store(process.env.DB_PATH ?? "./mensa.sqlite");
const handler = createApp({
  store,
  signatures: meshSignatures,
  chainUpstream: process.env.KOIOS_URL || undefined,
  chainToken: process.env.KOIOS_TOKEN || undefined,
});

createServer((req, res) => void handler(req, res)).listen(port, () => {
  console.log(`mensa backend listening on http://localhost:${port}`);
});
