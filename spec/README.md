# Protocol specification

This folder holds the **specification** of mensa: what the protocol
does and why it is safe, written as plain text (Markdown) for people to read.
Nothing in it is executed or built.

Use it to design a change before writing validators, and to review changes
against: if the code and the spec disagree, one of them is wrong.

## Conventions

- One document per protocol or feature (e.g. `giftcard.md`). Add new ones next
  to it and list them below.
- Each document describes **actors**, **assets**, **validators** (parameters,
  datum, redeemer, and the rules they enforce), **transactions** (inputs,
  outputs, mint), and the **invariants** the protocol must keep.
- Keep the spec in step with the code: a pull request that changes a validator
  updates its spec in the same change.
- Formal, machine-checked specifications belong to the formal-methods
  component, not here. This folder is the human-readable source of intent.

## Documents

- [`giftcard.md`](giftcard.md): the gift-card example protocol shipped with the
  generated project. Replace it with your own protocol's spec.

## Index

- [`asset_spending_period_limit`](asset_spending_period_limit.md): per-period cap on a native asset.
- [`treasury_fee`](treasury_fee.md): the 0.5% fee as a wallet rule.
- Supplier-list change: the recipient allow-list takes the list as a parameter, so a change swaps the script. The admin's `UpdatePermissions` removes the old script and adds the new one in one transaction and leaves every other entry, including the cap state, untouched.
- Money in: a customer deposits into the wallet by spending the wallet output with the library's Deposit action and putting it back with more of the payment asset. The datum, and so every rule and spending counter, must come out unchanged; no approval is needed. The transaction carries metadata label 7771 `{id, ref}` naming a payment request. A request is a record the backend keeps (customer, invoice number, amount, due date); whether it is paid is read from the chain: the wallet gained at least that amount in transactions naming the request.
- Making a desk from the app: the person who does it is the administrator and pays. A first transaction splits their coins into two seeds of known size (12 and 13 ADA) so the Settings output and the wallet each have a seed nothing else will spend; the transactions that store scripts are built from every other coin. Then: the Settings output, three transactions storing the wallet script and the six desk scripts as reference outputs at the native script "signed by the administrator" (a script address wallets do not watch, spendable by the administrator, who can take the ADA back and end the desk), the wallet mint with its datum, and the first deposit (a float of 15 ADA, plus any payment token chosen). The payment token is an existing one named by policy and name, the Mensa fee goes to the treasury address given, and the record that results has the same shape as the committed one. Progress is a resumable state, so a failed run carries on. The record is published to the backend, which stores it keyed by wallet address after checking it rebuilds to the same addresses and hashes. The backend scopes desks, requests, supplier-rule history and names by the desk's wallet address.
- Pause: the admin swaps the supplier list for an empty one (the same change as a supplier change). The allow-list script then permits no supplier, so every payment is refused by the wallet itself until the admin restores the list. Money stays in the wallet. The treasury, the payer's change addresses and the fee-estimation address remain on the script's list, as for any desk.
- Limit change: the spending cap, the ADA cap and the network-fee ceiling are parameters of their scripts, so the admin changes them the same way (one `UpdatePermissions` swapping each changed script, then one transaction publishing the new scripts as reference outputs). The new USDCx cap script is built with a `previous` parameter naming the script it replaces. Its registration check then accepts only that predecessor's exact current state (period and amount spent, read from the wallet input's datum), so a limit change keeps what was already spent in the period; a replacement that names a predecessor but starts from another state, or names one the wallet does not list, fails. A cap with no predecessor still has to start from the initial state. The library's ADA cap has no such parameter, so its limit is not editable in the app. Unchanged rules keep their state. The Mensa fee and the asset allow-list are not changed this way: the fee is the protocol's revenue and is fixed when the desk is created.
