import { createServer } from "node:http";

import { createApp } from "./app.js";
import { Store } from "./db.js";
import { meshSignatures } from "./signatures.js";

// Entry point: `npm run server`. Configuration comes from the environment:
//   PORT     (default 8787)
//   DB_PATH  (default ./mensa.sqlite)
const port = Number(process.env.PORT ?? 8787);
const store = new Store(process.env.DB_PATH ?? "./mensa.sqlite");
const handler = createApp({ store, signatures: meshSignatures });

createServer((req, res) => void handler(req, res)).listen(port, () => {
  console.log(`mensa backend listening on http://localhost:${port}`);
});
