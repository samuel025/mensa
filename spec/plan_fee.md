# `plan_fee`

The fee rule of a desk on the Business plan. It takes the place of [`treasury_fee`](treasury_fee.md) in the desk's `spenders`.

## Purpose

A Business desk pays a lower percentage and a charge for each month it is used. Both are rules of the wallet: a payment that leaves either out is not a valid transaction. A month with no payments costs nothing, because nothing can be collected without a transaction.

## Parameters (compile-time)

`wallet`, `wallet_token_name`, `treasury` (payment credential), `asset_policy`, `asset_name`, `fee_bps` (1 to 9999), `monthly_fee` (token units, more than 0), `period_ms` (more than the rounding slack of 120,000).

The app offers one set: `fee_bps` 10 (0.1%), `monthly_fee` 149 tokens (6 decimals), `period_ms` 30 days.

## Datum

`PlanState { paid_until }`: the POSIX ms until which the monthly charge is paid. Registration requires `0`.

## Rule

Let `spent`, `fee` and `amount = spent - fee` be as in `treasury_fee`.

- `spent <= 0`: the state must not change. Nothing is owed.
- Otherwise both validity bounds must be finite. The spend is **covered** when the whole range ends by `paid_until`.
  - Covered: `due = 0` and the state must not change.
  - Not covered: `due = monthly_fee`, and the new `paid_until` must lie in `[lower + period_ms - 120000, lower + period_ms]`, where `lower` is the start of the validity range.

Then `fee >= due` and `(fee - due + 1) * 10000 > amount * fee_bps`.

Why these bounds: the ledger accepts a transaction only inside its validity range, so a range that ends by `paid_until` proves the period is still paid. A range that ends later is charged, so an early `lower` cannot be used to avoid the charge. The new date is tied to `lower`, which cannot be in the future, so one charge cannot buy more than one period.

## Off chain

- The payment builder adds the charge when the validity range would end after `paid_until`. If at least 15 minutes of the paid period are left, it ends the range there instead, so the next period is not bought early.
- Deposits, team changes, supplier changes and limit changes carry `paid_until` unchanged.
- A limit change may not set the daily cap at or below the monthly charge: the first payment of a month counts both against the cap.
- A Business desk holds one currency. With two, a desk paying only in the second would never meet the charge.
- The approval screen accepts the percentage, or the percentage plus the monthly charge, and says which.

## Invariants covered by tests

- A new wallet cannot start as already paid.
- The first payment of a period pays the charge and the percentage; one unit less fails.
- Inside a paid period only the percentage is owed, and the date cannot move.
- A range that runs past the paid period is charged again.
- The new date can neither exceed one period nor be cut short.
- A spend without a finite end is refused; a spend that moves no token leaves the state alone.
- On a devnet: a payment claiming the month is paid is refused by this script; the first payment pays 149.1 on 100, a deposit keeps the date, the second pays 0.1.

## Not covered

- The chain sets a floor on what the treasury receives, not a ceiling: a transaction that pays the charge inside a paid period is valid if approvers sign it.
- Periods run for 30 days from the payment that bought them, not by calendar month.
- As with every payment rule, the administrator's `Close` runs none of this.
- The rates are parameters of the desk's own script. Someone deploying from the source can choose others; the plan prices are what the app and service offer.
