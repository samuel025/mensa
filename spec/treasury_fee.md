# `treasury_fee`

A delegated Smart Wallet script that makes the treasury fee a rule of the wallet.

## Purpose

The library's allow-list and cap scripts restrict where value may go and how much, but none can require that a particular output exists. Without this script the 0.5% fee is only a convention followed by the payment builder and checked by approvers.

## Parameters (compile-time)

`wallet`, `wallet_token_name`, `treasury` (payment credential), `asset_policy`, `asset_name`, `fee_bps` (1 to 9999).

## Datum

Stateless: the wallet datum entry for this script is `0`.

## Rule

Let `spent` be the net outflow of the asset from NFT-bearing wallet UTxOs (inputs minus outputs), `fee` the net quantity the treasury gains (outputs at its credential minus inputs at its credential), and `amount = spent - fee`. The spend is valid when

```
(fee + 1) * 10000 > amount * fee_bps      i.e.  fee >= floor(amount * fee_bps / 10000)
```

A spend that moves none of the asset out of the wallet owes no fee. That is what lets a desk with two currencies list one fee script for each: a payment in one owes nothing to the other's rule. The off-chain builder uses `floor(amount * bps / 10000)`, which is exactly the boundary.

## Invariants covered by tests

- The exact fee passes; one unit less fails; a larger fee passes.
- No treasury output fails.
- Treasury funds brought in as inputs do not count as a fee (net received).
- Splitting the payment across several payees still owes the fee on the total.
- Other assets sent to the treasury do not count.
- Tokens sent to the wallet address without the NFT do not hide spend.
- Parameter validation rejects 0, negative and 10000 bps.
- A devnet payment with no fee, and one at 0.49%, is refused with an error naming this script.

## Not covered

The fee is paid to a fixed treasury credential; changing it means a new script and an `UpdatePermissions`. The script does not check who the payees are; the recipient allow-list does.
