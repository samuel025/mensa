# Open questions

1. Is USDCx available on preprod (policy ID, asset name)? If not, mint a mock token of the same shape.
2. Exact MeshJS names and signatures in `@contracts-library/meshjs` for the Smart Wallet, allow-list, fee cap and period-limit factories.
3. How is a Settings instance deployed and referenced from the wallet?
4. How does `lovelace_spending_period_limit` keep its state, and can a new stateful USDCx cap sit beside the other delegated scripts?
5. Can the `recipient_datum_check` script require an invoice hash in the payout datum?
6. Approval latency: how long may an approver take before the validity range expires and the payment must be rebuilt?
