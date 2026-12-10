# Decisions

Format: what, why, date (UTC).

- 2026-12-10: Project scaffolded with `cardano-init --on-chain aiken --off-chain meshjs --devnet yaci` after 12:00 UTC; the first commit is the untouched generator output. Why: hackathon rule.
- 2026-12-10: Toolchain: aiken v1.1.24, just 1.59, yaci-devkit 0.12 (versions the generator asked for). Aiken binary lives in `~/.aiken/bin`.
- 2026-12-10: The first devnet run downloads a ~207 MB cardano-node, which exceeds the 150 s wait in `devnet/scripts/devnet-test.sh`. Pre-download it once into `~/.yaci-cli/cardano-node/` before running `just test` on a fresh machine.
