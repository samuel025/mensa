# `collection_fee`

The fee on money coming into a desk. It is listed under the wallet's `depositors`, so every `Deposit` must run it. Desks made before it have no depositor rules and take deposits free.

## Purpose

The payment fee rules run only when the wallet spends to a supplier. A desk used to collect money through payment links and then closed would pay nothing. This rule charges those deposits.

## Parameters (compile-time)

`wallet`, `wallet_token_name`, `treasury` (payment credential), `asset_policy`, `asset_name`, `fee_bps` (1 to 9999), `owners` (key hashes).

The app sets `fee_bps` 50 (0.5%) on both plans, so choosing Business is not a cheaper way to only collect. `owners` are the desk's administrator, or every member of a shared administrator. A desk with two currencies lists one instance per currency.

## Datum

`0`; the rule keeps no state.

## Rule

Let `received` be the wallet's net gain of the asset in the transaction.

- `received <= 0`: nothing is owed (ADA or another token was added).
- Any of `owners` is in the required signers: nothing is owed (the desk topping itself up).
- Otherwise, with `fee` the treasury's net gain: `fee >= 0` and `(fee + 1) * 10000 > (received + fee) * fee_bps`, that is, at least `fee_bps` of what was sent, rounded down.

## Off chain

- The deposit builder takes the fee out of the amount: a payer of 100 sends 100, the desk receives 99.5 and the treasury 0.5. The payer also adds 1.2 ADA, which the fee output must carry.
- A payment request is settled by what was sent (the wallet's gain plus the treasury's).
- Payments run the spending rules only.

## Invariants covered by tests

- A deposit with no fee, or one unit short, fails.
- A stranger's signature changes nothing; an owner's makes the deposit free.
- A deposit of none of the asset owes nothing; the treasury moving its own money to itself does not count.
- On a devnet: a deposit built without the fee is refused by this script; 100 sent leaves 99.5 in the desk and 0.5 with the treasury; the administrator tops up free; payments, a supplier change and closing still work.

## Not covered

- The administrator can replace the wallet's rules with `UpdatePermissions`, or take everything out with `Close`. Neither runs this rule on the way out. The app offers no way to remove a fee rule, but the chain does not forbid a transaction built by hand.
- Money sent to the desk's address directly, not through a deposit, carries no wallet token and cannot be spent. The pay page warns against it.
- A customer can pay the desk owner's own wallet instead, outside the desk. An owner topping up from that wallet then pays no collection fee; paying suppliers still carries the payment fee.
