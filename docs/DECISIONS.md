# Decisions

Format: what, why, date (UTC).

- 2026-12-10: Project scaffolded with `cardano-init --on-chain aiken --off-chain meshjs --devnet yaci` after 12:00 UTC; the first commit is the untouched generator output. Why: hackathon rule.
- 2026-12-10: Toolchain: aiken v1.1.24, just 1.59, yaci-devkit 0.12 (versions the generator asked for). Aiken binary lives in `~/.aiken/bin`.
- 2026-12-10: The first devnet run downloads a ~207 MB cardano-node, which exceeds the 150 s wait in `devnet/scripts/devnet-test.sh`. Pre-download it once into `~/.yaci-cli/cardano-node/` before running `just test` on a fresh machine.
- 2026-12-10: Read `lovelace_spending_period_limit` (contracts-library 0.2.0, logic in the `contracts-library-aiken` package). Its state `{period, acc_spend}` lives in the wallet datum's `spenders` map, read from the wallet input and checked against the wallet output, so a new stateful script does not depend on other delegated scripts. Period end is `(lower / interval + 1) * interval`; both validity bounds must be finite and inside one period. Our `asset_spending_period_limit` will reuse this shape with an `(policy, name)` asset in place of lovelace. Why: least new security-critical code, same audited-style pattern. Attribute the library in file headers and the README.
- 2026-12-10: Baseline verified: `just build` and `just test` (Aiken unit tests, off-chain tests, devnet GiftCard round-trip) all pass on the untouched scaffold. First `just test` on a fresh machine needs several hundred MB of Yaci downloads (cardano-node, yano, store); run `yaci-devkit up --enable-yaci-store` once and wait for it to be ready before relying on the 150 s test wait.
