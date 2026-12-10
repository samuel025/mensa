import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

// The off-chain package is consumed from source, so the app, the tests and the
// backend share one implementation of the checks, the decoder and the audit.
const offChain = fileURLToPath(new URL("../off-chain/src", import.meta.url));

export default defineConfig(({ mode }) => {
  // The root .env is the connection seam (AGENTS.md rule 3): whichever
  // component provisions a local endpoint writes INDEXER_URL there. A blank
  // value means "use the public provider", which the app handles itself.
  const root = loadEnv(mode, fileURLToPath(new URL("..", import.meta.url)), ["INDEXER_"]);
  return {
    plugins: [react()],
    resolve: {
      alias: { "@mensa": offChain, events: "events/", stream: "stream-browserify" }, // the chain library extends Node's EventEmitter and stream.Transform
      dedupe: ["@meshsdk/core", "@meshsdk/core-cst"],
    },
    define: { __INDEXER_URL__: JSON.stringify(root.INDEXER_URL ?? "") },
    server: { port: 5173, fs: { allow: [".."] } },
    build: { target: "es2022", chunkSizeWarningLimit: 6000 },
  };
});
