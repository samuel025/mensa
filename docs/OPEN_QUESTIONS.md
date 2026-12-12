# Open questions

1. ~~Is USDCx available on preprod?~~ Answered 2026-12-12: yes, Circle's token is policy `31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66`, asset name `5553444378`, obtained through the xReserve bridge. The demo desk was made earlier and holds a mock of the same shape.
2. Exact MeshJS names and signatures in `@contracts-library/meshjs` for the Smart Wallet, allow-list, fee cap and period-limit factories.
3. How is a Settings instance deployed and referenced from the wallet?
4. ~~State handling of `lovelace_spending_period_limit`~~ Answered 2026-12-10, see DECISIONS.md.
5. Can the `recipient_datum_check` script require an invoice hash in the payout datum?
7. ~~Enforce the 0.5% treasury fee on chain.~~ Answered 2026-12-10 by the `treasury_fee` script, see spec/treasury_fee.md. Original note: The desk's `fee_cap` script limits the network fee only; no script requires the treasury output. Needs a new validator that checks a minimum token output to the treasury address. Raised 2026-12-10.
6. Approval latency: how long may an approver take before the validity range expires and the payment must be rebuilt?
