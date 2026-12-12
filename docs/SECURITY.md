# Security notes

What Mensa protects against, what it does not, and where trust sits. Written for people deciding whether to use it.

## What the chain enforces

Approvals, supplier list, asset list, per-period cap (token and ADA), the 0.5% treasury fee and the network fee ceiling are scripts the wallet runs on every spend. They hold regardless of the backend or the app. Devnet tests cover an approved payment and the rejection of over-cap, unlisted-supplier and under-signed payments, and payments with no fee or a fee below 0.5%.

## Threats and limits

| # | Threat | Status |
|---|---|---|
| 1 | **Admin key.** The wallet is created with an admin key that can update permissions and close the wallet, withdrawing everything. | A desk can be created with a shared administrator: a native script that any 2 or more of the listed people satisfy (`adminPolicy.ts`; tested on the devnet, where the chain refuses the creator alone and another administrator alone). Two limits: the creator can act alone until the setup deadline, two hours after creation; and a desk made with one administrator key stays that way, so for it treat that key as the root of trust. |
| 2 | **Approvers click through.** A signer who does not read defeats a screen. | The approval screen decodes the transaction itself and blocks signing on a mismatch with the invoice. The cap bounds the damage. |
| 3 | **Backend compromise.** An attacker with the backend could alter invoice fields or swap the attached transaction. | The backend holds no keys and cannot sign. The approver's browser decodes the transaction and checks it against the invoice, so a swapped transaction fails the check. The invoice itself, though, is data the backend stores, so an approver should compare it with the source document. |
| 4 | **Fee payer's change.** The browser cannot know which output is the payer's change. | The wallet's own allow-list only lets change go to the desk's approvers, so an output to an approver's address with no token in it is accepted as change automatically. Any other unexplained output fails the check and blocks approval; there is no tick-box to override it. |
| 5 | **Receipt is not delivery.** The hash proves a payment against a file. | Documented. Match receipts to delivery in your own process. |
| 6 | **Look-alike receipts.** Anyone can attach the same metadata label to any transaction. | The audit counts a match only if the transaction also spent from the wallet; others are listed as look-alikes. |
| 7 | **Stale supplier list.** A supplier whose account is compromised stays on the list until it is changed. | The admin can swap the allow-list in one transaction (`supplierChange.ts`, tested on the devnet), so removing a supplier takes effect at once. It is an admin action, so it is as safe as the admin key. The Suppliers screen does it from the admin's wallet. |
| 8 | **Dust and spam.** Unsolicited outputs sent to the wallet address. | The audit scans the wallet's transactions in bounded pages and reports when it stops early. |
| 9 | **Preview dependencies.** ContractsLibrary v0.2.0 and `@contracts-library/meshjs@next` are previews and have not been audited as used here. | Pinned versions. Not audited. Do not hold funds you cannot afford to lose. |
| 10 | **Approval window.** A signed transaction is valid for a bounded time; after that it must be rebuilt and re-signed. | The backend rejects signatures after the window and offers a reset. |
| 12 | **The treasury address is fixed in the fee script.** If the treasury key is lost or compromised, fee revenue goes to the wrong place until the script is replaced. | Replacing it is a new script plus an admin `UpdatePermissions`. Use a multi-signature treasury. |
| 11 | **Duplicate payment.** The same invoice paid twice. | The backend refuses duplicate invoice numbers and file hashes per desk. Nothing on chain prevents a second payment (see OPEN_QUESTIONS 5). |
| 13 | **The backend forwards chain reads.** `/api/chain/*` passes a fixed list of Koios read endpoints through, because Koios does not send CORS headers on real responses and a page cannot read it directly. A hostile or wrong backend could feed the builder false chain data. | It forwards nothing that writes, and the allow-list rejects `submittx` and path tricks (tested). A false view could only make a built transaction fail or be refused: the approver's screen decodes the final transaction itself, and the chain enforces the rules whatever the builder saw. |
| 14 | **The supplier-version registry in the backend is not authority.** A hostile backend could list a wrong supplier list or reference output. | Every version is checked against the rule hash in the wallet datum before use, so a wrong entry is ignored and cannot redirect a payment; at worst it hides the real list, which makes building fail, not pay the wrong party. The hash fixes the whole set of addresses the desk can pay, but not which of them are suppliers and which are approvers' own: that split is the server's label. The Suppliers screen lists any address the rule allows that is neither a supplier nor a current approver's. |
| 15 | **One admin key can raise limits, and can reset the day's spending by removing the cap and adding it back.** A limit change through the app keeps the count (the new cap script names the one it replaces and can only start from its state), but the library lets the admin remove any script, so an admin who adds a cap with no predecessor starts the count from zero. | Same trust as the supplier list: it is an admin action, so it is as safe as the admin key, and the screens say to use a multi-signature admin. Approvers cannot change limits. The Mensa fee is not editable in the app, though the same key could still swap that script by hand. |
| 16 | **Anyone can deposit, and a deposit competes with payments.** A deposit spends the wallet output with the library's Deposit action and needs no approval (the desk has no depositor rules), so anyone can add money, and anyone could also keep spending the single wallet output with tiny deposits to slow payments down. | It is a nuisance, not a theft: a deposit cannot change the rules or the spending counters (the datum must come out unchanged) or take anything out. Payments are rebuilt and retried. Not fixed on chain. |
| 17 | **Money sent straight to the wallet address is stuck.** The wallet is one output; a plain send to its address creates another output the wallet cannot spend. | The pay page builds the deposit so customers never send plainly, and says so. Nothing on chain stops a customer who ignores it. |
| 23 | **An announced team stays announced.** A change that was never applied can be applied later by the administrator. | The Team screen shows it until it is applied or replaced; only the administrator can do either. To drop it, announce the team you do want. |

## Not audited

None of the new Aiken code has had an independent review. The cap script has 48 unit tests and a devnet test, and one guard was mutation-checked, which is not a substitute for an audit.

## Making desks from the app

| # | Risk | What stops it, or why it is accepted |
|---|---|---|
| 18 | **About 100 ADA is held as a deposit per desk, and the administrator can destroy the stored scripts.** The scripts sit at the native script "signed by the administrator", which wallets do not watch, so an ordinary spend cannot take them. | Deliberate: the administrator already controls the desk's rules, so being able to remove the stored scripts adds no power over other people's money, and it lets them take the deposit back. Spending them ends the desk: it can no longer pay anyone. The Settings screen asks for confirmation. Desks made before this change used an address nobody can spend from, so their deposit cannot be recovered. |
| 19 | **A half-made desk.** Seven transactions are signed one at a time; a closed tab leaves some on the network. | Progress is saved in the browser and the steps already confirmed stay on the network; starting again carries on from the last one. A desk that never gets its wallet is just locked storage; no funds of anyone else are involved. |
| 20 | **The publishing server can lie about a desk.** It serves the record that people open from an invitation. | The invitation page rebuilds the scripts from the record and refuses one whose addresses or hashes do not match its own parameters; the app shows a desk as live only when the wallet's datum lists the record's hashes; a customer's deposit goes to the wallet address in the link they were sent. A server that served a different record for a wallet could make an approver's screen fail, not make the chain accept a payment the desk's rules refuse. |
| 21 | **No accounts on the server.** Anyone who knows a desk's wallet address can change the names saved for it or add payment requests under it. | Names and requests are display data; what is paid and to whom is decided by signed transactions and the wallet's rules. Not fixed: the cost of fixing it is signed writes from the administrator's wallet. |
| 22 | **The Mensa fee is a rule the administrator controls.** A customer's administrator holds the key that can swap the fee script, so the 0.5% is enforced by the desk's rules at each payment, not against a customer who changes them. | Stated in the pitch: the fee pays for the hosted service, audit page and support. Source is open, so anyone could deploy a desk with no fee. |

## Reporting

Open an issue on the repository, or contact the maintainers privately for anything that puts funds at risk.
