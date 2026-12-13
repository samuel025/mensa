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
- [`treasury_fee`](treasury_fee.md): the 0.5% fee of a Starter desk, as a wallet rule.
- [`collection_fee`](collection_fee.md): the 0.5% fee on money others pay into a desk, as a deposit rule.
- [`virtual_account`](virtual_account.md): an address per order whose money can only go into one desk.
- [`plan_fee`](plan_fee.md): the Business plan's 0.1% and monthly charge, in its place.
- Administrator: the credential that may run the wallet's `UpdatePermissions` and `Close` and the Settings contract's propose and apply. It is either one key, or a **shared administrator**: the native script `any [ all [sig creator, before setupEndsSlot], atLeast threshold [sig admin...] ]` with a threshold of at least 2. The library's `is_authorized` accepts a script credential that appears in the transaction's withdrawals, so each administrator action carries a zero-ADA withdrawal from the script's reward account (registered once, at creation) and the signatures of the people signing. No contract changes; a single-key desk builds exactly the same scripts as before.
  - The creator branch exists because creating a desk needs the administrator's authority before anyone else has signed. It only validates transactions whose validity ends by `setupEndsSlot` (two hours after creation), so it can never be used again after that. Until then the creator can act alone, and anyone relying on the desk should treat it as shared only once the slot has passed.
  - The desk's stored scripts (the refundable deposit) sit at the same script, so taking them back needs the same people.
  - Invariant: after `setupEndsSlot`, fewer than `threshold` of the listed keys cannot change the rules, change the approvers, close the wallet or spend the stored scripts.
- Team change (who approves payments, and how many must): the Settings contract's two steps, both run by the administrator. **Announce** spends the Settings output and writes `next` with `next_apply` at least the desk's delay (one hour) after the end of the transaction's validity; `current` is unchanged, so payments still need the old team. **Apply**, valid only from `next_apply`, moves `next` into `current`. An announced team that is never applied has no effect, stays announced until the administrator applies it or announces another, and can be applied at any later time.
  - The recipient allow-list also names the approvers' addresses, so that whichever approver pays a network fee can take the change. A team change that alters those addresses swaps that script in the **same transaction** as the announcement, then publishes it, as for a supplier change. From the announcement, then, a new approver's address can receive change and a removed one's cannot.
  - Both steps move the Settings output, which payments read as a reference input: a payment prepared earlier can no longer be submitted and must be prepared again. The current output is found by its NFT.
  - Each approver's address given with a change must hash to that approver's key.
  - A shared administrator's members are fixed in its script. Removing an approver does not remove them as an administrator.
  - A verifier reads the team from the Settings reference input of the payment it checks, not from the desk as it is now.
- Supplier-list change: the recipient allow-list takes the list as a parameter, so a change swaps the script. The admin's `UpdatePermissions` removes the old script and adds the new one in one transaction and leaves every other entry, including the cap state, untouched.
- Currencies: a desk holds one currency, or two. Each has its own cap script and its own fee script, the same two validators applied to that asset, and the asset allow-list names both. All are listed under `spenders`, so every spend runs every one of them:
  - a cap whose asset does not leave still requires its state carried forward (the same spent amount within a period, zero in a new one), so a payment advances both states and grows only the paid one;
  - a fee rule whose asset does not leave asks nothing;
  - each currency's cap and fee are independent. There is no exchange rate and no combined limit.
  - A payment moves one currency. The approval screen and the verifier reject a payment that also sends the other to the supplier or the treasury.
  - An invoice or payment request names its currency, and only deposits in that currency count towards a request.
  - The currencies are fixed when the desk is made. Their limits can be changed like the first (the replacement cap names its predecessor and keeps the period's count).
  - The builder keeps two as the maximum: each currency adds two scripts that run on every spend (measured for a two-currency payment on a devnet: 5.1M memory of 16.5M, 1.7B steps of 10B, about 2.2 KB of 16 KB).
- Batch payment: one spend of the wallet with one output per line, up to 20, under one receipt `{hash, id}` whose hash is the SHA-256 of the CSV file. No contract changes: the recipient allow-list checks every output, the caps count the total that leaves, and the treasury fee is owed on the total. All lines are in one currency; all are paid or none. Each line's output carries 1.5 ADA from the wallet and the fee output 2 ADA, counted by the ADA cap. The approval screen requires the transaction's supplier outputs to be exactly the lines, each as often as listed. The verifier accepts several payees under one receipt and lists them. (A batch of 20 on a devnet: 3.8 KB of 16 KB, network fee about 1.1 ADA.)
- Closing (withdraw everything): the administrator runs the library's `Close` on the wallet. One transaction burns the wallet NFT, unregisters every script the datum lists (their registration deposits come back), and leaves everything the wallet held to the change output, the administrator's address. No payment rule runs, so no approver signs and neither the caps nor the treasury fee applies. A shared administrator needs its threshold of signatures; a co-signer's browser requires that the transaction spends the wallet output, burns only the wallet NFT, unregisters exactly the listed scripts, and pays a single non-script address, which it shows. A second transaction then spends the stored reference outputs to return the storage deposit; it is allowed once the network's mint history shows the wallet NFT burned. Reference scripts replaced by earlier rule changes stay where they are.
- ADA in the desk: every payment leaves with ADA on its outputs, so the wallet is topped up with ADA by the same Deposit action as money. An ADA-only deposit carries no request label. Anyone can do it; rules and counters are unchanged.
- Money in: a customer deposits into the wallet by spending the wallet output with the library's Deposit action and putting it back with more of the payment asset. The datum, and so every rule and spending counter, must come out unchanged; no approval is needed. The transaction carries metadata label 7771 `{id, ref}` naming a payment request. A request is a record the backend keeps (customer, invoice number, amount, due date); whether it is paid is read from the chain: the wallet gained at least that amount in transactions naming the request.
- Making a desk from the app: the person who does it is the administrator and pays. A first transaction splits their coins into two seeds of known size (12 and 13 ADA) so the Settings output and the wallet each have a seed nothing else will spend; the transactions that store scripts are built from every other coin. Then: the Settings output, three transactions storing the wallet script and the six desk scripts as reference outputs at the native script "signed by the administrator" (a script address wallets do not watch, spendable by the administrator, who can take the ADA back and end the desk), the wallet mint with its datum, and the first deposit (a float of 15 ADA, plus any payment token chosen). The payment token is an existing one named by policy and name, the Mensa fee goes to the treasury address given, and the record that results has the same shape as the committed one. Progress is a resumable state, so a failed run carries on. The record is published to the backend, which stores it keyed by wallet address after checking it rebuilds to the same addresses and hashes. The backend scopes desks, requests, supplier-rule history and names by the desk's wallet address.
- Backend sign-in (off chain, not authority over money): a change to the backend's records needs a session obtained by signing a one-time message with a wallet (CIP-30 `signData`). The identity is the hash of the key that signed, and it must be an administrator or approver of the desk concerned (approvers as last read from the chain). Submitting a signature on a transaction, and asking the server to re-read the team from the chain, need no session.
- Pause: the admin swaps the supplier list for an empty one (the same change as a supplier change). The allow-list script then permits no supplier, so every payment is refused by the wallet itself until the admin restores the list. Money stays in the wallet. The treasury, the payer's change addresses and the fee-estimation address remain on the script's list, as for any desk.
- Limit change: the spending cap, the ADA cap and the network-fee ceiling are parameters of their scripts, so the admin changes them the same way (one `UpdatePermissions` swapping each changed script, then one transaction publishing the new scripts as reference outputs). The new USDCx cap script is built with a `previous` parameter naming the script it replaces. Its registration check then accepts only that predecessor's exact current state (period and amount spent, read from the wallet input's datum), so a limit change keeps what was already spent in the period; a replacement that names a predecessor but starts from another state, or names one the wallet does not list, fails. A cap with no predecessor still has to start from the initial state. The library's ADA cap has no such parameter, so its limit is not editable in the app. Unchanged rules keep their state. The Mensa fee and the asset allow-list are not changed this way: the fee is the protocol's revenue and is fixed when the desk is created.
