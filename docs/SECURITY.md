# Security notes

What Mensa protects against, what it does not, and where trust sits. Written for people deciding whether to use it.

## What the chain enforces

Approvals, supplier list, asset list, per-period cap (token and ADA) and the network fee ceiling are scripts the wallet runs on every spend. They hold regardless of the backend or the app. Devnet tests cover an approved payment and the rejection of over-cap, unlisted-supplier and under-signed payments.

## Threats and limits

| # | Threat | Status |
|---|---|---|
| 1 | **Admin key.** The wallet is created with an admin key that can update permissions and close the wallet, withdrawing everything. | Not mitigated by Mensa. Put the admin key behind its own multi-signature and treat it as the root of trust. |
| 2 | **Approvers click through.** A signer who does not read defeats a screen. | The approval screen decodes the transaction itself and blocks signing on a mismatch with the invoice. The cap bounds the damage. |
| 3 | **Backend compromise.** An attacker with the backend could alter invoice fields or swap the attached transaction. | The backend holds no keys and cannot sign. The approver's browser decodes the transaction and checks it against the invoice, so a swapped transaction fails the check. The invoice itself, though, is data the backend stores, so an approver should compare it with the source document. |
| 4 | **Fee payer's change.** The browser cannot know which output is the payer's change. | Such outputs fail the check until the approver ticks that they recognise the address. |
| 5 | **Receipt is not delivery.** The hash proves a payment against a file. | Documented. Match receipts to delivery in your own process. |
| 6 | **Look-alike receipts.** Anyone can attach the same metadata label to any transaction. | The audit counts a match only if the transaction also spent from the wallet; others are listed as look-alikes. |
| 7 | **Stale supplier list.** A supplier whose account is compromised stays on the list until it is changed. | The list change flow is not built yet. Until then, changing it means a new allow-list script and an admin update. |
| 8 | **Dust and spam.** Unsolicited outputs sent to the wallet address. | The audit scans the wallet's transactions in bounded pages and reports when it stops early. |
| 9 | **Preview dependencies.** ContractsLibrary v0.2.0 and `@contracts-library/meshjs@next` are previews and have not been audited as used here. | Pinned versions. Not audited. Do not hold funds you cannot afford to lose. |
| 10 | **Approval window.** A signed transaction is valid for a bounded time; after that it must be rebuilt and re-signed. | The backend rejects signatures after the window and offers a reset. |
| 12 | **The 0.5% Mensa fee is not enforced on chain.** The payment builder adds the fee output and the approver's screen checks it, but no script requires it. A requester could build a payment without it; the chain would accept it if the other rules pass. | Approvers' check is the only guard. Enforcing it needs a script that requires a treasury output, listed in OPEN_QUESTIONS. |
| 11 | **Duplicate payment.** The same invoice paid twice. | The backend refuses duplicate invoice numbers and file hashes per desk. Nothing on chain prevents a second payment (see OPEN_QUESTIONS 5). |

## Not audited

None of the new Aiken code has had an independent review. The cap script has 38 unit tests and a devnet test, and one guard was mutation-checked, which is not a substitute for an audit.

## Reporting

Open an issue on the repository, or contact the maintainers privately for anything that puts funds at risk.
