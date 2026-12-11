# Mensa

A stablecoin payment desk for organisations on Cardano. Suppliers are paid in USDCx from a smart wallet whose rules are enforced by the wallet's own scripts: M-of-N approvals, a supplier allow-list, an asset allow-list, a spending cap per period, a 0.5% fee to a treasury, and a ceiling on the network fee. A payment that breaks one of these is an invalid transaction, not a request someone can approve by mistake.

Each payment also carries the SHA-256 of the invoice file, so anyone holding the file can later find the payment.

Status: deployed and used on the Cardano preprod test network, and tested end to end on a local devnet. The USDCx on preprod is a **mock token** we mint ourselves (real USDCx was not found on preprod); see [Status](#status) and [Deployed on preprod](#deployed-on-preprod).

## Team

Samuel ([@samuel025](https://github.com/samuel025)). Add the other team members here before submitting.

## What is new and what is borrowed

Mensa is built on the [ContractsLibrary](https://github.com/input-output-hk/contracts-library-aiken) Smart Wallet (Apache-2.0). It is used as a dependency (`input-output-hk/contracts-library-aiken` v0.2.0 on-chain, `@contracts-library/meshjs` off-chain).

| | Source |
|---|---|
| Smart Wallet, Settings, recipient and asset allow-list scripts, multisig, library bindings | Borrowed (ContractsLibrary, unmodified dependency) |
| `lovelace_spending_period_limit` logic | Adapted into `on-chain/lib/mensa/asset_spending_period_limit_logic.ak`, attributed in the file header |
| `off-chain/test-support/devnet.ts`, `fixtures.ts` | Borrowed from the library's e2e tests, attributed in the headers |
| Project layout, `giftcard` example, Justfiles | Output of `cardano-init`, left as generated (first commit) |
| `asset_spending_period_limit`: a per-period cap on a native asset (USDCx), with 38 unit tests | New |
| `treasury_fee`: requires the treasury output on every payment, with 13 unit tests | New |
| Payment building from the deployment record, in the browser and the CLI (`off-chain/src/deploy/`) | New |
| Desk composition: six scripts, reference-script deployment, payment builder with fee output and receipt metadata | New (`off-chain/src/desk*.ts`, `payment.ts`) |
| Changing the supplier list and the limits: the admin swaps the changed rule scripts, with the other rules and their state untouched (replacing a cap script restarts that period's count) | New (`supplierChange.ts`, `deploy/versions.ts`, the Suppliers and Settings pages) |
| Signature backend: invoices, witness merging, audit log | New (`off-chain/src/server/`) |
| Transaction decoder and invoice checks | New (`decodeTx.ts`, `rules.ts`) |
| Audit lookup by invoice hash, with look-alike detection | New (`audit.ts`) |
| Web app: landing, dashboard, approval, audit | New (`frontend/`) |

The `docs/DECISIONS.md` log records each design choice with its reason.

## How it works

```
 requester            approvers                 chain
 ─────────            ─────────                 ─────
 register invoice
 (file hash, supplier, amount)
 build payment tx ──► decode the tx in the browser
                      compare with the invoice
                      sign (CIP-30) ─────────► wallet scripts run:
                                               approvals · suppliers · asset · cap · fee
                                               pass → paid, receipt on chain
                                               fail → transaction invalid
```

The backend stores invoices and merges signatures. It never holds keys, and an approver's screen does not take what is being paid from it: the browser decodes the transaction CBOR itself.

### Rules

| Rule | Enforced by | Breach |
|---|---|---|
| M-of-N approvals | Smart Wallet + Settings reference input | Quorum missing, transaction rejected |
| Supplier allow-list | full recipient allow-list script | Output to an unlisted address |
| Asset allow-list | asset allow-list script | Any other token leaves the wallet |
| Spending cap per period | `asset_spending_period_limit` | Period total over the cap, or a falsified total |
| Treasury fee (0.5%) | `treasury_fee` script (new) | No fee output, or below 0.5% of the payment |
| Network fee ceiling | `fee_cap` script | Transaction fee above the limit |

The running spend lives in the wallet datum and the cap script requires the new total to equal the old one plus this payment. See [`spec/`](spec/) for the full specification.

## Run it

Requirements: [`just`](https://just.systems), Node 22 or newer, [Aiken](https://aiken-lang.org) v1.1.24, and for the devnet tests `npm install -g @bloxbean/yaci-devkit`.

```bash
just build    # blueprint, off-chain library, web app
just test     # Aiken tests, off-chain tests, web app tests, devnet integration tests
```

### The app on preprod: one command

```bash
just -f frontend/Justfile preprod
```

This starts the signature backend and the web app together against the deployment in `deployments/preprod.json`, and prints the address to open: http://127.0.0.1:5173. Connect a browser wallet set to the Cardano preprod network. It needs no setup: with no key it reads the chain through Koios.

To use your own provider key, copy [`frontend/.env.example`](frontend/.env.example) to `frontend/.env.local` and set:

| Provider | Settings | Where the key goes |
|---|---|---|
| Koios (default) | `VITE_PROVIDER=koios`, `VITE_PROVIDER_KEY=<optional Koios token>` | Kept in the backend; never sent to the page |
| Blockfrost | `VITE_PROVIDER=blockfrost`, `VITE_PROVIDER_KEY=<your project id>` | Used by the page directly, so it is visible in the browser |

Both providers work for the payment builder and for the audit page. A Blockfrost-compatible URL (Demeter, Yaci Store) can be set in `VITE_CHAIN_URL` instead. The backend forwards Koios because Koios does not send CORS headers on its real responses, so a page cannot read it directly; the forwarding is limited to a fixed list of read endpoints.

### The app on a local devnet

```bash
just -f devnet/Justfile dev          # starts the devnet, writes INDEXER_URL to .env
cd off-chain && npm run server       # signature backend on :8787
just -f frontend/Justfile dev        # web app on http://localhost:5173
```

A running devnet overrides the provider settings above. The deployment record is for preprod, so the builder is for preprod only; on a devnet the app shows invoices and the audit.

## Business model and pitch

Mensa earns a **0.5% fee on every supplier payout**, paid to the treasury address by the `treasury_fee` script: a payment without it does not validate (a no-fee payment was refused on preprod, see the table below). Rates can differ per desk because the fee is a parameter of that desk's script. The slides, with the unit economics and the honest list of what is and is not built, are in [`docs/pitch/Mensa-pitch.pdf`](docs/pitch/Mensa-pitch.pdf) (source: [`docs/pitch/index.html`](docs/pitch/index.html)).

The revenue figures in the deck are illustrative arithmetic, not forecasts, and the pricing tiers other than the 0.5% standard fee are a proposal. Because the code is open source, a customer could deploy a desk with a lower fee; the fee pays for the hosted service, audit page and support.

## Deploy to preprod

```bash
cd off-chain
# no API key needed: the deploy reads preprod through Koios. Optional, in git-ignored .env.local:
#   DEMETER_API_KEY=...   use Demeter instead   |   KOIOS_TOKEN=...   a Koios token for higher rate limits
npm run preprod:wallets    # creates deploy keys (git-ignored) and prints the addresses to fund
npm run preprod:status     # balances against what each address needs
npm run preprod:deploy     # token, Settings, six reference scripts, wallet, deposit
```

`preprod:deploy` resumes after a failure instead of repeating steps, and writes `deployments/preprod.json`: addresses, script hashes, reference outputs and transaction hashes, with no secrets. Without `PAYMENT_ASSET=policyId.assetNameHex` it mints a mock USDCx (a native-script policy only the admin key can use); the record says `mock: true`. The same deploy code is rehearsed against a local devnet in `src/deploy/deploy.integration.test.ts`, which also reloads the desk from the record and pays a supplier using nothing else.

## Deployed on preprod

Everything below is on the Cardano **preprod** network, and is also in `deployments/preprod.json`. The payment token is a **mock USDCx** minted by our own native-script policy (we have not found the real USDCx policy on preprod); the record marks it `mock: true`.

| Contract | Script address | Script hash / policy id |
|---|---|---|
| Smart Wallet (spend address) | `addr_test1wrqp7zj5xamq6yrkdyutadch5vm69dcf0d0gkyc4njvfptgszcr5n` | `c01f0a5437760d10766938beb717a337a2b7097b5e8b13159c9890ad` (wallet policy: mints the wallet NFT, name `WALLET`) |
| Settings (approver set, 2 of 3) | `addr_test1wz4glnnq7acapdg8lp7sfal7xtsx9cy0c8m0ehv7lctfuss396klu` | `aa8fce60f771d0b507f87d04f7fe32e062e08fc1f6fcdd9efe169e42` (settings policy, token `SETTINGS`) |

The six rule scripts are staking-credential (withdraw) validators, so they have a script hash and no spend address. Each is deployed as a reference script.

| Rule script | What it enforces | Script hash |
|---|---|---|
| `recipients` | Supplier allow-list (library) | `b23005a05d7d3ed4ad8152581bc139df11b67d5af84914dc54f2cc7b` |
| `assets` | Asset allow-list (library) | `4751ebad646389a55a18735ce013ada378a3916d95ab2d14b3f09ede` |
| `tokenCap` | Per-period USDCx cap (**new**: `asset_spending_period_limit`) | `16aa8c59a07e4438bb3f7ea433f631d6b0b00fd4f105a796db63a6dd` |
| `adaCap` | Per-period lovelace cap (library) | `6c1b15660a07cd3945ce881c7b47ed112e10fe477b2f1fe425860c6f` |
| `feeCap` | Network-fee ceiling (library) | `022f8f321b8d3edd2774eba38a8a29530f7fd477d27ebd52a3ee9ec3` |
| `treasuryFee` | 0.5% treasury fee (**new**: `treasury_fee`) | `f5276b6d055dcf542a03aba08496ed961a53908438a878c6026cdc93` |

| Payment token (mock USDCx) | Policy id | Asset name (hex) |
|---|---|---|
| USDCx | `93014c7195e82f9aad1aaf9910930f65327f2766b297c4d30e91be38` | `5553444378` |

Treasury (fee) address: `addr_test1qq950g82v4t4mfs0etyfx3j58raddwfkv6vvxw80f40jzky2dexqyyrsemr2hyggckgg9d05skf4fkhl6262nln85qkq6lau4y`

Deployment transactions: token `501eb8341433cde76822aaa33fb0e033db046ad62a0046188e7f5587c9b1ad80`, settings `b73ed448f487308c33c416e333face71dd89dc131b3af9b7f559b42ad00ba81e`, wallet mint `f7039e7ef52197e3dac59547e6d40489fb3fce4f46623965a2fe9ce528b83438`, first deposit `bc0d1555b671bc28df45c734034cd541c14b407b6042e70b119bacbc178c4402`, and three reference-script batches `a4c34b678017569442416060c12cee9fc61966cf19505e03f17bd93bd4d9264b`, `b64150c02b1e1e3cd31ac598b6db22b52e8929d990bef9c19f8c5bdb85fa8af7`, `6d1ccdf60f39c93d4ec479c3f19950a7d2e00f9b412610a705722fc2cd77becb`.

## Live on preprod

The desk is deployed on the Cardano preprod network (`deployments/preprod.json` has every address, script hash and transaction). It holds a mock USDCx, not the real stablecoin, because we have not found its preprod policy id.

| What happened | Result | Transaction |
|---|---|---|
| Pay a listed supplier 100 USDCx, 2 of 3 approvers sign | **Accepted.** Supplier received 100, treasury 0.5 (0.5%), wallet kept 899.5, receipt in metadata label 7770 | `edbd32f081fc5bf28fff2cdf2b8f479dcab398f7550888c54d6187ddffc38f84` |
| Pay a listed supplier 25 USDCx **from the web app**: built in the browser, signed by two approvers with a real browser wallet, submitted from the app. Supplier received 25, treasury 0.125 (0.5%), receipt `INV-001` | **Accepted** | `7cebc842eaa70d5e6a3f9437f152c891bc6243bcd74688af4453b2e68ae9e562` |
| Same payment with no treasury fee | **Refused** by the `treasury_fee` script | none (see below) |
| Pay an address that is not on the supplier list | **Refused** by the `recipients` script | none (see below) |

A refused payment is rejected when the transaction's scripts are evaluated, before it is submitted, so it has no transaction hash. The refusal is the script failing, and the error names the script's hash. Run them yourself with `npm run preprod:pay accept|nofee|stranger` in `off-chain/` (it needs the git-ignored deploy keys, so it only works on the deployer's machine). The first payment's receipt carries a placeholder in the hash field, the invoice ID padded, not a SHA-256; later payments hash the invoice ID.

## Status

- Works and tested: the cap and fee scripts (56 Aiken tests), the full desk on a devnet (approved payment with the treasury fee, over-budget, unlisted-supplier, one-signature, no-fee and short-fee rejections), the backend with real witnesses, the audit lookup, the decoder, the web app against the real backend.
- Done in the app: an approver connects a wallet on the invoice screen and builds the payment there. The desk's six rules are evaluated first, so a payment they refuse never reaches the approvers. The page then decodes the transaction itself and checks it against the invoice before it enables signing. Start it all with `just -f frontend/Justfile preprod`.
- Verified with a real wallet: connecting a browser wallet, building the payment, signing as two different approvers, submitting, and finding it again on the audit page. The first payment above and the 50 USDCx one were made from a command-line tool; the 25 USDCx one went through the app.
- Done, with a limit on what was verified: the Suppliers screen (`#/desk/suppliers`, reached from the desk page). It reads the list in force and checks it against the rule script the wallet lists on chain, shows a before/after diff, and applies a change as two admin transactions (swap the rule, publish the new script) from the admin's wallet. The whole sequence is tested end to end on the devnet, including a payment to the new supplier built from nothing but the resolved record. In a browser it was driven against preprod up to the wallet's signature prompt with a stand-in wallet; **signing and submitting the two admin transactions with a real wallet has not been done yet.**
- Done: the Settings screen (`#/desk/settings`) shows every protection in plain words and lets the administrator change the daily spending limit, the ADA limit and the network-fee ceiling, using the same two-transaction swap. The devnet test lowers a limit (a payment over it is refused by the new script, one under it goes through), then raises it again on top of the first change. As with suppliers, the browser flow was driven against preprod up to the wallet prompt only; **signing with a real wallet has not been done.** Changing a limit restarts that day's spending count from zero (a new cap script can only be registered with a fresh counter).
- Not done: the emergency close flow, and changing the approvers or how many must approve (the settings output allows it through a propose-and-apply step with a delay, but there is no screen for it).
- Wallet connection and signing in the browser are implemented but have only been exercised through the underlying functions, not with a live wallet extension.

## Limits

These are written up in [`docs/SECURITY.md`](docs/SECURITY.md). In short:  the wallet's admin key can change the rules and withdraw everything; approvers must read what they sign; a receipt proves a payment against a file, not delivery of goods; the ContractsLibrary release used is a preview.

## Layout

```
on-chain/    Aiken validators and tests (writes blueprint/plutus.json)
off-chain/   MeshJS library, payment builder, backend, audit, decoder, tests
frontend/    Vite + React web app
devnet/      Yaci DevKit devnet and smoke test
spec/        Specification
docs/        DECISIONS.md, OPEN_QUESTIONS.md, SECURITY.md
```

## Licence

Apache-2.0 for the borrowed parts as noted above. Add the licence for the new work before submitting.
