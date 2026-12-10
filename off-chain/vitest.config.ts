import { defineConfig } from "vitest/config";

// Test files run one after another. The integration tests share one devnet
// faucet, and its top-ups fail when two files draw on it at the same time.
export default defineConfig({
  test: { fileParallelism: false },
});
