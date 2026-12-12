# asset_spending_period_limit

A delegated Smart Wallet script (withdraw-zero, registered under `spenders`) that caps the cumulative outflow of one native asset per fixed period. It exists because the ContractsLibrary spending limits cap lovelace only, so a stablecoin such as USDCx could otherwise leave the wallet in any amount.

Adapted from `lovelace_spending_period_limit` in contracts-library-aiken v0.2.0 (Apache-2.0). New here: the capped quantity is one `(policy, name)` asset, and a negative outflow is rejected.

## Parameters

| Name | Meaning |
|---|---|
| `wallet` | Wallet script credential |
| `wallet_token_name` | Asset name of the wallet NFT |
| `asset_policy`, `asset_name` | The one asset that is capped |
| `interval` | Period length in POSIX ms, `> 0` |
| `max_spend` | Token units allowed per period, `>= 0` |

## State

`{period, acc_spend}` in the wallet datum's `spenders` map under this script's hash. `period` is the end of the charged period (a multiple of `interval`); `0` means none started. Initial state must be `{0, 0}`.

## Rule for one Spend

1. Both validity bounds are finite.
2. `period = (lower / interval + 1) * interval`, and the whole range lies inside `[period - interval, period)`.
3. `outflow` = quantity of the asset in NFT-bearing wallet inputs minus quantity in NFT-bearing wallet outputs. Outputs at the wallet address without the NFT do not count as returned funds.
4. `outflow >= 0`.
5. `period >= current.period`. If equal, `expected = current.acc_spend + outflow`; otherwise `expected = outflow` (rollover).
6. `expected <= max_spend`.
7. The wallet output's state equals `{period, expected}`.

## Known limits

- One script caps one asset. A desk with two currencies lists two copies; a spend must satisfy both, including the one whose asset does not move (its state is carried forward with nothing added).
- The cap counts the asset leaving the wallet, including any fee output to the treasury address.
- The wallet admin can still replace this script through `UpdatePermissions` or drain the wallet with `Close`. The cap binds spends, not the admin.
- Validity ranges must sit inside one period, so a payment must be signed and submitted within its validity window.
