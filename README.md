# Mensa

A stablecoin payment desk for organisations on Cardano. Suppliers are paid in USDCx from a smart wallet whose rules are enforced by the wallet's own scripts: M-of-N approvals, a supplier allow-list, an asset allow-list, a spending cap per period, a fee to a treasury on payments out (0.5% on the Starter plan; 0.1% and a monthly charge on Business) and on money others pay in (0.5%), and a ceiling on the network fee. A payment that breaks one of these is an invalid transaction, not a request someone can approve by mistake.

**Try it:** https://mensapay.vercel.app. No wallet needed to look around: the [public treasury](https://mensapay.vercel.app/#/treasury) shows the live preprod desk, and [Proof of payment](https://mensapay.vercel.app/#/verify?tx=985fa9b410118737e1e6a3ca8225b83d5baae5fed40e463befa3cb665e2d1173) checks a real payment from the chain alone. Approving or sending a payment needs a CIP-30 wallet on preprod and the desk's approver keys. The first load can take up to a minute while the backend wakes (see [`docs/DEPLOY.md`](docs/DEPLOY.md)).

Each payment also carries the SHA-256 of the invoice file, so anyone holding the file can later find the payment.

## See it in three minutes

No wallet, no test money and nothing to install. All on the preprod test network.

1. [The public treasury](https://mensapay.vercel.app/#/treasury): the rules in force on the demo desk, read from the chain, and its payments.
2. [Check a single payment](https://mensapay.vercel.app/#/verify?tx=985fa9b410118737e1e6a3ca8225b83d5baae5fed40e463befa3cb665e2d1173): approvals, supplier, fee and receipt, from the chain alone.
3. [Check a batch payment](https://mensapay.vercel.app/#/verify?tx=3208b95505790501fe9cad233c913c1d450c8882cb6dac04edc19f7c7bca446d): three suppliers paid in one transaction.
4. [A desk with two currencies](https://mensapay.vercel.app/#/treasury?d=addr_test1wqseeu9lxpljsg54v6mxxnsxf6uprxy2qjy9kxfyxcp7mucl9pcpv).

Making a desk of your own is optional: it takes about 3 to 5 minutes, seven signatures and about 160 test ADA in your wallet.

Status: deployed and used on the Cardano preprod test network, and tested end to end on a local devnet. The USDCx on preprod is a **mock token** we mint ourselves. Circle’s real USDCx does exist on preprod (policy `31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66`), but the demo desk was made before we found it; see [Status](#status) and [Deployed on preprod](#deployed-on-preprod).

## Team

Solo entry: Samuel ([@samuel025](https://github.com/samuel025)).

## What is new and what is borrowed

Mensa is built on the [ContractsLibrary](https://github.com/input-output-hk/contracts-library-aiken) Smart Wallet (Apache-2.0). It is used as a dependency (`input-output-hk/contracts-library-aiken` v0.2.0 on-chain, `@contracts-library/meshjs` off-chain).

| | Source |
|---|---|
| Smart Wallet, Settings, recipient and asset allow-list scripts, multisig, library bindings | Borrowed (ContractsLibrary, unmodified dependency) |
| `lovelace_spending_period_limit` logic | Adapted into `on-chain/lib/mensa/asset_spending_period_limit_logic.ak`, attributed in the file header |
| `off-chain/test-support/devnet.ts`, `fixtures.ts` | Borrowed from the library's e2e tests, attributed in the headers |
| Project layout, `giftcard` example, Justfiles | Output of `cardano-init`, left as generated (first commit) |
| `asset_spending_period_limit`: a per-period cap on a native asset (USDCx), with 48 unit tests | New |
| `treasury_fee`: requires the treasury output on every payment, with 13 unit tests | New |
| Payment building from the deployment record, in the browser and the CLI (`off-chain/src/deploy/`) | New |
| Desk composition: six scripts, reference-script deployment, payment builder with fee output and receipt metadata | New (`off-chain/src/desk*.ts`, `payment.ts`) |
| Changing the supplier list and the limits: the admin swaps the changed rule scripts, with the other rules and their state untouched (a replacement USDCx cap script names the one it replaces and keeps what was already spent; the ADA cap is fixed) | New (`supplierChange.ts`, `deploy/versions.ts`, the Suppliers and Settings pages) |
| Signature backend: invoices, witness merging, audit log | New (`off-chain/src/server/`) |
| Transaction decoder and invoice checks | New (`decodeTx.ts`, `rules.ts`) |
| Audit lookup by invoice hash, with look-alike detection | New (`audit.ts`) |
| Independent verifier and public treasury page, reading only the chain | New (the Verify and Treasury pages) |
| Making a desk from the browser, invitation links, several desks on one backend, withdrawing everything and closing, taking the storage deposit back | New (`deploy/selfServe.ts`, `deploy/close.ts`, `deploy/recover.ts`, the Start and Join pages) |
| Customer payment requests and deposits into a desk | New (the Get paid and Pay pages) |
| Web app: landing, home, payments, suppliers, team, settings | New (`frontend/`) |
| Shared administrator: rule changes and closing need several people, with a queue where each co-signer checks the transaction before signing | New (`adminPolicy.ts`, `adminCheck.ts`; a native script, using the library's script authorization) |
| Paying up to 20 suppliers from a CSV file in one approved transaction | New (`batch.ts`, the Pay several page) |
| Adding and removing approvers and changing how many must agree, announced on chain and applied after the desk's delay | New (`deploy/team.ts`, the Team page; the library's Settings contract provides the delay) |
| Amounts also shown in the reader's own currency (an estimate for reading; nothing signed or enforced uses it) | New (`frontend/src/lib/fx.ts`, `components/Local.tsx`) |
| Wallet sign-in: the backend takes changes to a desk only from that desk's own people | New (`server/auth.ts`, `frontend/src/lib/session.ts`) |
| `plan_fee`: the Business plan's percentage and monthly charge | New (`plan_fee.ak`, `planFee.ts`) |
| `collection_fee`: the fee on money others pay into a desk | New (`collection_fee.ak`, `collectionFee.ts`), on the library's depositor mechanism |
| A checkout button other sites can embed, and the order check for their server | New (`frontend/public/embed.js`, `pages/Checkout.tsx`, `verify --order`) |
| Two currencies in one desk, each with its own daily limit and fee rule | New (`desk.ts`; the cap and fee scripts above, applied a second time) |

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

The backend stores invoices and merges signatures, and takes changes only from a desk's own people, signed in with their wallets. It never holds keys, and an approver's screen does not take what is being paid from it: the browser decodes the transaction CBOR itself.

### Rules

| Rule | Enforced by | Breach |
|---|---|---|
| M-of-N approvals | Smart Wallet + Settings reference input | Quorum missing, transaction rejected |
| Supplier allow-list | full recipient allow-list script | Output to an unlisted address |
| Asset allow-list | asset allow-list script | Any other token leaves the wallet |
| Spending cap per period | `asset_spending_period_limit` | Period total over the cap, or a falsified total |
| Treasury fee, Starter (0.5%) | `treasury_fee` script (new) | No fee output, or below 0.5% of the payment |
| Treasury fee, Business (0.1% + 149 a month) | `plan_fee` script (new), in place of the line above | Below 0.1%, or the first payment in 30 days without the 149 |
| Network fee ceiling | `fee_cap` script | Transaction fee above the limit |
| Collection fee (0.5%) | [`collection_fee`](spec/collection_fee.md) script (new), on deposits | A deposit from anyone but the administrator with less than 0.5% to the treasury |

A desk may hold **two currencies**, chosen when it is made: the cap and fee scripts are listed once for each, and the asset list names both. An invoice or payment request names its currency, a payment moves one of them, and each has its own daily limit. There is no exchange rate and no combined total.

**Who can change the rules.** The administrator holds the wallet's `UpdatePermissions` and `Close`, so the payment rules bind payments and not the administrator: a transaction built by hand could remove a rule, a fee included, though the app offers no way to. A desk made in the app with two or more people can share its administrator: changing the suppliers or limits, closing the desk, or changing the approvers on chain then takes, say, 2 of 3, and no single key can do it. It is a native script, so there is no new validator to trust: the wallet already accepts a script as its authority. The creator can act alone for the first two hours, because setting the desk up needs that authority before anyone else has signed. After that the creator-only branch can never be used again. When one person saves a change, the others open the app, their browser reads the transaction itself and the chain and confirms it does only what is shown, and they sign. See [`spec/README.md`](spec/README.md).

The running spend lives in the wallet datum and the cap script requires the new total to equal the old one plus this payment. See [`spec/`](spec/) for the full specification.

## Run it

Requirements: [`just`](https://just.systems), Node 22.13 or newer, [Aiken](https://aiken-lang.org) v1.1.24, and for the devnet tests `npm install -g @bloxbean/yaci-devkit`.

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

| Plan | What the customer pays | State |
|---|---|---|
| Starter | 0.5% of every supplier payment, no subscription | Built, enforced by `treasury_fee` |
| Business | 0.1% of every payment, plus 149 USDCx with the first payment in each 30 days | Built, enforced by [`plan_fee`](spec/plan_fee.md) |
| Collecting | 0.5% of money others pay into a desk, on both plans | Built, enforced by [`collection_fee`](spec/collection_fee.md) on desks made from now on |
| Cash-out to local currency | A share of the conversion fee of a licensed partner | Proposed: not built, no partner yet |

Business is cheaper than Starter above about 37,250 USDCx a month. The landing page shows both plans, and the new-desk form is where one is chosen. There is no billing system: the chain collects both plans' fees inside the payments themselves, and a month with no payments costs nothing. The plan is chosen when a desk is made. One currency only on Business.

The slides, with the features, the unit economics and the list of what is and is not built, are in [`docs/pitch/Mensa-pitch.pdf`](docs/pitch/Mensa-pitch.pdf) (source: [`docs/pitch/index.html`](docs/pitch/index.html)). The revenue figures there are illustrative arithmetic, not forecasts. Because the code is open source, a customer could deploy a desk with other rates; the fee pays for the hosted service, audit page and support.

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

Everything below is on the Cardano **preprod** network, and is also in `deployments/preprod.json`. The payment token is a **mock USDCx** minted by our own native-script policy. Circle’s real USDCx does exist on preprod (policy `31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66`), but the demo desk was made before we found it; the record marks it `mock: true`.

| Contract | Script address | Script hash / policy id |
|---|---|---|
| Smart Wallet (spend address) | `addr_test1wrucyxr06e3adj3h3w7dmplfy5pv6rkfmvap5dneclqxyvqjqzeqw` | `f982186fd663d6ca378bbcdd87e92502cd0ec9db3a1a3679c7c06230` (wallet policy: mints the wallet NFT, name `WALLET`) |
| Settings (approver set, 2 of 3) | `addr_test1wp8363k7tz5d4lsafk3n5ykxk2fn5sthynmk3xq5ldywn4q65haly` | `4f1d46de58a8dafe1d4da33a12c6b2933a417724f7689814fb48e9d4` (settings policy, token `SETTINGS`) |

The six rule scripts are staking-credential (withdraw) validators, so they have a script hash and no spend address. Each is deployed as a reference script.

| Rule script | What it enforces | Script hash |
|---|---|---|
| `recipients` | Supplier allow-list (library) | `fc6cf34d790f58e8220690f0fe811e3566d09be9552352e59b80d7ac` |
| `assets` | Asset allow-list (library) | `18649da6ba76d4d084bab6c96f20d20cf9e8ccfa1a52de9ff094adf0` |
| `tokenCap` | Per-period USDCx cap (**new**: `asset_spending_period_limit`) | `9e171ed9ac956b17ed5c6073d8254bd2f17295bcaf2dfb475ab18bb6` |
| `adaCap` | Per-period lovelace cap (library) | `a0ec17c3f604d55e70d30132da9d55cd1740339778f11c229d1facfd` |
| `feeCap` | Network-fee ceiling (library) | `2572bd8fa68d55b306e258c83bbf3a5c09791ed6df91ae93df8a238b` |
| `treasuryFee` | 0.5% treasury fee (**new**: `treasury_fee`) | `490ceedf76eba002d41e222de81818bc687b02674e298f75f44f25ef` |

| Payment token (mock USDCx) | Policy id | Asset name (hex) |
|---|---|---|
| USDCx | `93014c7195e82f9aad1aaf9910930f65327f2766b297c4d30e91be38` | `5553444378` |

Treasury (fee) address: `addr_test1qq950g82v4t4mfs0etyfx3j58raddwfkv6vvxw80f40jzky2dexqyyrsemr2hyggckgg9d05skf4fkhl6262nln85qkq6lau4y`

Deployment transactions: token `bedcc7394426425e453957abc50876212e7cd5c498e384055f933eb3ccff3a8c`, settings `9cd2c97f20c5460c1677e17dce3f919f2f3ca02027ca1b950975ff3b15740d20`, wallet mint `90cfbb4ce09b50dd9f61b1a855bf87f32f9948a8e8e7756e703499fa66c3e520`, reference scripts `102de569b0052720a502977ab6ea41ef66c2f246eefe6d107ce623dffdc50784`, `23b343e64bc552605a23181f8410f1c316b7bb20c330e2ca3e00e94c337e796b`, `f88563fc55fe94acde9b15aec882bcbe870be65d10b034d36470e6b3237db1dd`, deposit `34e7d12f5c17bfdc7e302b0e774da3ad0e919505385c7b4ec4e3baf6cd9acb20`.

## Live on preprod

The desk is deployed on the Cardano preprod network (`deployments/preprod.json` has every address, script hash and transaction). It holds a mock USDCx, not the real stablecoin. Circle’s real USDCx does exist on preprod (policy `31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66`).

| What happened | Result | Transaction |
|---|---|---|
| Pay a listed supplier 100 USDCx, 2 of 3 approvers sign | **Accepted.** Supplier received 100, treasury 0.5 (0.5%), receipt in metadata label 7770 | `941b04f23b93e456279d39b7849b8b70d65bf877d697c364d71256b9a178da7e` |
| Pay a listed supplier 50 USDCx, 2 of 3 approvers sign | **Accepted.** Supplier received 50, treasury 0.25 | `da99656d41c98f306bdb92fbb02dbf8a3a12e9a5926291c549d5d0c9342cd8de` |
| Pay a listed supplier 100 USDCx **from the web app** on this desk: built in the browser, signed by two approvers with a real browser wallet, receipt `INV-001` | **Accepted**, and the verifier confirms it | `985fa9b410118737e1e6a3ca8225b83d5baae5fed40e463befa3cb665e2d1173` |
| A customer wallet (holding none of the desk's keys) deposits 40 USDCx into the desk against a payment request | **Accepted.** The wallet gained 40, its rules and spending counters are unchanged; the verifier confirms it | `6eaf272392b0aba59f64f0491719402aea53dd7eafce9cf8262957855849e93f` |
| A customer pays a payment request **from the web app**: opened from the pay link, signed with a real browser wallet, 10 USDCx into the desk, request `INV-005` | **Accepted.** The wallet gained 10, rules and counters unchanged; the verifier confirms it | `b60ddd875e3bccc14d232dc4afed0e1161516338bfedfb724e8c8a47baffd14b` |
| A second desk made from the web app by a wallet that is not ours: seven transactions signed and paid for by that wallet, the desk published and then opened from its link | **Done.** Desk wallet `addr_test1wqgyal3e0suml5j0kplq2rnmqmjh2v0j67xs3ld6ehkutwsmlehzh`, record in `deployments/archive/preprod-self-serve-desk.json`; the app reads its six rule hashes back from the wallet's datum and shows the desk as live | settings `621c8ea6…67ab4`, wallet mint `04da9c95…96341`, starting funds `9976283c…d85bf` |
| Same payment with no treasury fee | **Refused** by the `treasury_fee` script | none (see below) |
| Pay an address that is not on the supplier list | **Refused** by the `recipients` script | none (see below) |

Both accepted payments above, and the earlier desk's payments, pass the independent verifier from the chain alone (`npm run verify -- <transaction id>`, see below). The desk was redeployed once for the limit-change work, so the older payments sit on the previous desk, whose record is kept in `deployments/archive/`: 100 USDCx `edbd32f081fc5bf28fff2cdf2b8f479dcab398f7550888c54d6187ddffc38f84`, 50 USDCx `28bb5f455deaa83aacf7ec4bb8810ad25ab128ea164a692f1ea2cb4b5bb0fdfd`, and a 25 USDCx payment `7cebc842eaa70d5e6a3f9437f152c891bc6243bcd74688af4453b2e68ae9e562` made from the web app with a real browser wallet (it still verifies: `npm run verify -- 7cebc842… --record ../deployments/archive/preprod-first-desk.json`).

A refused payment is rejected when the transaction's scripts are evaluated, before it is submitted, so it has no transaction hash. The refusal is the script failing, and the error names the script's hash. Run them yourself with `npm run preprod:pay accept|nofee|stranger` in `off-chain/` (it needs the git-ignored deploy keys, so it only works on the deployer's machine). The receipts of these payments hash the invoice ID, standing in for an invoice file.

### A desk on the Business plan

Made with `DESK=business PLAN=business npm run preprod:deploy`; the record is `deployments/preprod-business.json`. Wallet: `addr_test1wz2j6qhe0pklvdqtj2fjxcfqalsa27vthhzhyv9e4y6jk7sl4tqvl`. The token is a mock of ours. [Its public page](https://mensapay.vercel.app/#/treasury?d=addr_test1wz2j6qhe0pklvdqtj2fjxcfqalsa27vthhzhyv9e4y6jk7sl4tqvl).

| What was tried | Result | Transaction |
|---|---|---|
| First payment of the month, 100 USDCx | **Accepted.** Fee 149.10: 0.1% plus the monthly 149 | `ea2a4a929db1434de7ff618961881a42129fafc84126736d9230178128f30343` |
| A second payment, 20 USDCx | **Accepted.** Fee 0.02 | `a20093c148602e099dcce1186cc2533bbbcda79c8bc5ddfff4c29f78170adef3` |
| 20 USDCx with the percentage left out | **Refused** by `plan_fee` before submission, so there is no transaction | none |

Both accepted payments pass the independent verifier: `npm run verify -- <transaction id> --record ../deployments/preprod-business.json`.

### A desk with the collection fee

Made with `DESK=collection PAYMENT_ASSET=<mock USDCx> npm run preprod:deploy`; the record is `deployments/preprod-collection.json`. Wallet: `addr_test1wr93fxtyvs0xrft5cxayq29pq8dkjn4thxkm80hspjt5juqd96jzu`. Its `collection_fee` script is `bd4b93129d2f89942695ed44340ae36ff14470b8913ce6e662969e57`. [Its public page](https://mensapay.vercel.app/#/treasury?d=addr_test1wr93fxtyvs0xrft5cxayq29pq8dkjn4thxkm80hspjt5juqd96jzu).

| What was tried | Result | Transaction |
|---|---|---|
| A customer pays 100 USDCx in, with none of the desk's keys | **Accepted.** The desk got 99.50, the treasury 0.50 | `07ba28915c7bf3a7d171b4f1bddf9099278752051365664f70b83232cc268edd` |
| The same, built with the fee left out | **Refused** by `collection_fee` before submission, so there is no transaction | none |
| The desk pays a supplier 50 USDCx | **Accepted.** Fee 0.25 | `7ac1d52ada3e11a7ab9ce081089dbed5792a2294a2b314d2117763db641526b1` |

Both accepted transactions pass the independent verifier: `npm run verify -- <transaction id> --record ../deployments/preprod-collection.json`.

### A second desk with two currencies

Made with the same code from the command line (`DESK=two-currencies SECOND_CURRENCY=tEUR npm run preprod:deploy`); the record is `deployments/preprod-two-currencies.json`. It holds the mock USDCx and a second mock token, **tEUR** (policy `93014c7195e82f9aad1aaf9910930f65327f2766b297c4d30e91be38`, asset name `74455552`), each with its own daily limit and fee rule. Both tokens are ours and have no value. [Its public page](https://mensapay.vercel.app/#/treasury?d=addr_test1wqseeu9lxpljsg54v6mxxnsxf6uprxy2qjy9kxfyxcp7mucl9pcpv).

Wallet: `addr_test1wqseeu9lxpljsg54v6mxxnsxf6uprxy2qjy9kxfyxcp7mucl9pcpv`. The second currency's cap script is `f386d4b0ea23ba5908833ea901f07737b63e0030ff424ea889e10fb2`, its fee script `f2900d3b175f3a90155a591a1a68dddcb40eeb7d5412db6ef13b3d6a`.

| What happened | Result | Transaction |
|---|---|---|
| Pay a supplier 50 tEUR, 2 of 3 approvers sign | **Accepted.** All 8 rules ran; fee 0.25 tEUR | `35bd330a14317edb4f17ec10bc2f8dbdc553abbd2111ce2d7b86aa4abb0f36d0` |
| Pay the same supplier 20 USDCx from the same wallet | **Accepted.** Fee 0.1 USDCx | `2829c531791c34f832fd88121f6f129d442eee141d7434a1805cb640ae409d4c` |
| A customer deposits 10 tEUR against a payment request | **Accepted.** Rules and spending counters unchanged | `e457f301cb1c36df465cbe21c6aa1eb6451551277534b2c9092b00596a2ac2a8` |
| Pay 10 tEUR with the fee left out | **Refused** by the second currency's fee rule before submission, so there is no transaction | none |

The three accepted transactions pass the independent verifier: `npm run verify -- <transaction id> --record ../deployments/preprod-two-currencies.json`.

## Status

- Done: taking payments on another site. One script and `Mensa.pay` open a window where the buyer pays into a desk; the site's [Docs page](https://mensapay.vercel.app/#/docs) and [`docs/EMBED.md`](docs/EMBED.md) have the code and the server-side check, and [a demo shop](https://mensapay.vercel.app/shop.html) shows it. Run on preprod from the demo shop with a stand-in wallet that signs for real (`bf9cfcf02caf9a8b6615417debe2b065f3d6adf65d8f2ae952c57e84cc2912c2`). Not yet signed with a real browser wallet.
- Done: the collection fee. `collection_fee` runs on every deposit to a desk made from now on and requires 0.5% to the treasury unless the administrator signed. Tested with 9 Aiken tests, on a devnet and on preprod (see above): a deposit without the fee is refused. Not yet signed with a real browser wallet. Desks made earlier, including the preprod desks listed above, take deposits free. Making a desk now takes about 160 test ADA (205 with two currencies).
- Done: the Business plan. `plan_fee` requires 0.1% of each payment and, with the first payment in each 30 days, 149 USDCx more. Tested with 18 Aiken tests, on a devnet (a payment claiming the month was already paid is refused) and on preprod (see below). The new-desk form offers the plan. In a browser on preprod with a stand-in wallet, a desk was created on it and paid from twice; the first payment took the month's charge and the second did not. Not yet signed with a real browser wallet.
- Works and tested: the cap and fee scripts (88 Aiken tests; 93 with the five from the template), the full desk on a devnet (approved payment with the treasury fee, over-budget, unlisted-supplier, one-signature, no-fee and short-fee rejections), the backend with real witnesses, the audit lookup, the decoder, the web app against the real backend.
- Done in the app: an approver connects a wallet on the invoice screen and builds the payment there. The desk's six rules are evaluated first, so a payment they refuse never reaches the approvers. The page then decodes the transaction itself and checks it against the invoice before it enables signing. Start it all with `just -f frontend/Justfile preprod`.
- Verified with a real wallet: connecting a browser wallet, building the payment, signing as two different approvers, submitting, and finding it again on the audit page. That was done on the previous desk (the 25 USDCx payment) and again on the current one (`INV-001`, 100 USDCx); the current desk's other two payments were made from the command-line tool.
- Done: a public treasury page (`#/treasury`, no wallet needed). It reads the rules in force from the wallet's datum on the network, lists the desk's payments from its transactions, shows spending by day against the limit, and lists policy changes with the transaction that published each new rule. Payments the rules refuse leave nothing on the network, so they cannot be listed.
- Done: an independent verifier. `npm run verify -- <transaction id>` in `off-chain/`, and the Proof of payment page (`#/verify`), read the transaction and the wallet output it spent from Koios, with no backend or database, and check that the desk's wallet paid, every rule the wallet listed ran and passed, one supplier received the amount, the treasury got exactly 0.5%, enough approvers signed, and (given the file) the invoice matches the receipt. Tested offline against captured preprod responses and tampered copies. A verified payment can be downloaded as a receipt file (JSON, or printed to PDF) that carries the transaction, amounts, invoice fingerprint, who approved and every check, with the command to repeat the check without Mensa.
- Done, with a limit on what was verified: the Suppliers screen (`#/desk/suppliers`, reached from the desk page). It reads the list in force and checks it against the rule script the wallet lists on chain, shows a before/after diff, and applies a change as two admin transactions (swap the rule, publish the new script) from the admin's wallet. The whole sequence is tested end to end on the devnet, including a payment to the new supplier built from nothing but the resolved record. In a browser it was driven against preprod up to the wallet's signature prompt with a stand-in wallet; Both admin transactions have since been signed with a real browser wallet, on a desk made from the web app.
- Done: the Settings screen (`#/desk/settings`) shows every protection in plain words and lets the administrator change the daily USDCx spending limit and the network-fee ceiling, using the same two-transaction swap. The devnet test lowers the limit (what was already spent still counts: a payment that would pass the new limit is refused by the new script, one under it goes through, and a replacement that tries to start from zero is refused by the chain), then raises it again on top of the first change. As with suppliers, the browser flow was driven against preprod up to the wallet prompt only; This has since been signed with a real browser wallet. A limit change keeps the day's spending count. A malicious admin could still remove the cap and add it back with a fresh count, so share the administrator.
- Done: anyone can make a desk of their own from the web app (`#/start`), with no command line. Five questions (name, approvers and how many must agree, first suppliers, daily limit, review), then the person's own wallet signs the seven transactions that put the desk on the network and pays for them. Nothing is held by us that could spend their money. The finished desk is published to the Mensa server so the people named as approvers can open it from an invitation link (`#/join/<wallet address>`), and a customer's pay link carries the desk it belongs to. One backend now serves many desks: requests, names and rule history are kept per desk wallet. A desk needs about 160 test ADA up front, of which about 115 is a deposit for storing the desk's rules that the administrator can take back by closing the desk from Settings (see Known limits). Proven on the devnet from a wallet holding one coin, and on preprod through the real web page with a wallet that signs for real (the second-desk row in the table above). We have also made a desk from the web app with our own browser wallet: `addr_test1wzyg9rr6jukjcpe9qv8tr8pe5e89ku4h2zc00hqyehuev8gaematz`.
- Done: a home screen that depends on who is signed in. The page a person lands on compares the connected wallet with the desk's administrator and approvers. A visitor sees how to start; the administrator sees a setup checklist (name the team, check suppliers and limits, fund the desk, send the first payment) and an Add funds box; an approver sees what needs their approval; a wallet that is not on the desk sees its address to send to the administrator. Payments moved to their own tab. The funding box uses the same deposit code as the customer pay page (`frontend/src/lib/depositFlow.ts`) and has not been signed with a real wallet yet; the pay page has.
- Done: money in. The Get paid screen (`#/desk/receive`) creates a payment request for a customer (name, invoice number, amount, due date) with a link, `#/pay/<id>`. The customer connects their own Cardano wallet there and pays into the desk: the app builds a deposit into the desk's wallet, they sign and pay the fee, and the request marks itself paid when the network shows the deposit, which is read from the chain and not from our database. Anyone can deposit, but a deposit cannot change the rules or the spending counters, and on desks made since the collection fee it must carry that fee. Tested on the devnet from a wallet with none of the desk's keys, and on preprod with the supplier test account (`npm run preprod:deposit`). The browser flow was also done with a real wallet (the `INV-005` row above). The verifier and the public page understand deposits too.
- Done: pause and resume (`#/desk/settings`). The admin swaps the supplier list for an empty one, so the wallet's own allow-list refuses every payment until the list is restored; tested on the devnet (a payment while paused is refused by the allow-list script, one after resuming is accepted). Also signed with a real browser wallet.
- Done: paying several suppliers at once (`#/desk/batch`). Upload a CSV file of supplier, amount and reference (up to 20 rows); the approvers approve the whole list once and one transaction pays it, all or nothing. Every row is checked against the approved list first, and the approval screen checks the transaction pays exactly those rows. Tested on the devnet at 20 rows, and on preprod in two browsers (`3208b95505790501fe9cad233c913c1d450c8882cb6dac04edc19f7c7bca446d`, three rows, signed by stand-in wallets), and again with a real browser wallet.
- Done: adding ADA to a desk (on the desk's home screen). Each payment takes a few ADA out of the desk along with the money, so a desk needs topping up; a desk made in the app starts with 15 ADA, enough for two or three payments.
- Done: a shared administrator. Rule changes and closing need several people; each co-signer's browser reads the transaction and checks it before they sign. Tested on the devnet, where the chain refuses one administrator acting alone, and used on preprod for a team change signed by two administrators (stand-in wallets that sign for real).
- Done: sign in with your wallet. The first change you make asks your wallet to sign a short message (no transaction, no money); the server then accepts changes to a desk only from its administrators and approvers, for a week. Tested with real signatures from a test wallet and with a real browser wallet.
- Done: changing the team (`#/desk/team`). The administrator adds or removes approvers and sets how many must agree. It is announced on chain first and can be put in force after the desk's delay (an hour); until then payments need the old team. The same transaction lets a new approver's wallet pay network fees. With a shared administrator the others check and sign it like any other change. Tested on the devnet through a full announce, wait, apply and a payment by the new approver, and in two browsers on preprod with stand-in wallets. A change has also been announced from a real browser wallet.
- Done: amounts in your own currency. A picker in the header adds "≈ ₦…" (or GHS, KES, GBP, EUR and others) beside token amounts. The token is taken to be worth one US dollar and the rate comes from [ExchangeRate-API](https://www.exchangerate-api.com); it is an estimate for reading, the desk still pays in its token, and no money reaches a bank account.
- Not done: accounting export, supplier records, and approval rules that depend on the amount.
- Done: withdrawing everything and closing (Settings). The administrator, or enough of a shared one, takes out all the money the desk holds in one transaction and then the storage deposit in a second. The devnet tests do this with a two-currency desk and with a shared administrator; it has not been signed with a real browser wallet yet.

## Planned

None of this is built.

| Planned | What it would add |
|---|---|
| Virtual accounts | A new address for every order, created by a shop with its secret key. The buyer just sends money to it, with no wallet connection. A contract lets that money go only into the shop's desk, less the fee, so neither the key nor Mensa can take it. |
| More for the checkout button | Server notifications (webhooks), API keys for shops, refunds, and currencies other than the desk's main one |
| No extra ADA for buyers | Move the roughly 1.2 ADA that travels with the fee from the buyer to the seller |
| Cash-out to local currency | A supplier's stablecoins turned into naira, cedi and so on by a licensed partner, with a share of the conversion fee to Mensa |
| Changing plan | Move a desk between Starter and Business without making a new one, using the same rule swap as supplier changes |
| For Business customers | Accounting export, supplier records and priority support |
| Approval rules by amount | For example, three approvers above a set sum |
| Going live | Real USDCx, mainnet, and an independent audit of our four validators |

## Known limits

Written up in more detail in [`docs/SECURITY.md`](docs/SECURITY.md). What this does not do:

- **It does not stop the same invoice being paid twice on chain.** The approvers sign the exact transaction, so the amount and supplier cannot change after approval. But the chain does not remember which invoices were paid. Before a payment is created, the app checks the chain for a payment from the desk that carries the same invoice file fingerprint and warns, and the user must confirm to go on. That is a check in the app, not a rule of the wallet. A stricter version needs an on-chain set of paid invoices, which we did not build.
- **A desk needs ADA as well as money.** About 4 ADA leaves with each single payment and 1.5 ADA with each row of a batch, to the recipients' outputs; the desk's daily ADA limit counts it. A batch holds at most 20 rows.
- **One payment at a time.** The wallet is a single UTxO, so two payments built from the same state cannot both succeed (tested on the devnet). The second must be rebuilt.
- **The administrator is powerful.** It can change the suppliers and limits, and can remove a rule altogether, which would reset the day's spending count. Share it between several people when making the desk. A desk made with one administrator, including the demo desk below, cannot be changed to a shared one. A limit change through the app keeps the count; the ADA limit cannot be changed in the app.
- **Approvers must read what they sign.** The app decodes the transaction and checks it against the invoice, but a wallet signs whatever it is given.
- **Local-currency figures are estimates.** They come from a third-party daily rate, which can differ from the rate you would actually get (in Nigeria the official and market rates have differed widely). No rule, signature or record uses them. Choosing a currency makes your browser ask that service for rates; nothing about you or the desk is sent.
- **A receipt proves a payment matches a file**, not that goods were delivered or the invoice was honest.
- **Two currencies at most, fixed when the desk is made.** An existing desk cannot gain one. Both are assumed to have six decimal places, as stablecoins do. A second currency adds about 45 test ADA to the cost of making a desk.
- **The token is a mock USDCx** on preprod, and the ContractsLibrary release used is a preview. Our new scripts have had no independent audit.
- **The Business plan's charge has a floor on chain, not a ceiling.** The wallet refuses too little; a payment that includes the 149 inside a paid month is valid if the approvers sign it (their screen shows the charge). Periods are 30 days from the payment that bought them, not calendar months.
- **The administrator can take all the money out.** Closing a desk runs none of the payment rules: no approver signs, and neither the daily limit nor any fee applies, so a desk could be emptied this way to avoid the fee (at the price of making a new desk). This comes from the wallet contract's `Close` action. Use a shared administrator so that no one person can do it.
- **A new desk needs about 115 test ADA of deposit.** The desk's scripts are stored as reference outputs at a script address that only the administrator's key can spend from (the native script "signed by the administrator"). Wallets do not watch script addresses, so a stray spend cannot take them, and the administrator can take the ADA back on purpose from Settings ("Withdraw everything and close"), which first sends whatever the desk holds to the administrator and ends the desk. The money that is not returned is the network fees and small minimums, about 6 ADA, and the deposits for scripts that an earlier supplier or limit change replaced, which stay at the script address. The deposit is inherent: each desk's scripts are built from its own parameters, so desks cannot share storage. A desk made before this change (the second-desk row in "Live on preprod") keeps its scripts at an address nobody can spend from, so its deposit is gone for good. Recovery is tested on the devnet; the deposit step has also been run on preprod with a real browser wallet.
- **Data survives restarts only with a Postgres database.** Set `DATABASE_URL` (for example a free Neon database) on the server and everything is kept: desks, names, requests and payments in progress. Without it the server writes to a file that hosts like Render's free tier clear on every restart; then a desk made in the app is put back automatically the next time its owner opens the app, but payments in progress and requests are lost. Our hosted server uses a Neon database. Both engines are tested with the same checks (Postgres against an in-process copy).
- **The server that publishes desks is a convenience, not an authority.** It checks that a published record is consistent with itself, not that the desk exists; the app reads the chain before trusting a desk (it shows a desk as live only when the wallet's datum lists the record's script hashes). It has no passwords or accounts: to change anything you sign a one-time message with your wallet, and the server takes changes to a desk only from that desk's administrators and approvers. Reading is open to anyone who knows the desk's wallet address, including saved names, requests and payments in progress.
- **A team change takes a while and interrupts payments in progress.** It can be put in force an hour or more after it is announced (up to two with a shared administrator), and payments already prepared have to be prepared again.
- **Removing an approver does not remove them as an administrator.** A shared administrator's members are fixed when the desk is made.

## Layout

```
on-chain/    Aiken validators and tests (writes blueprint/plutus.json)
off-chain/   MeshJS library, payment builder, backend, audit, decoder, tests
frontend/    Vite + React web app
devnet/      Yaci DevKit devnet and smoke test
deployments/ Public records of the preprod desks
spec/        Specification
docs/        DECISIONS.md, OPEN_QUESTIONS.md, SECURITY.md, DEPLOY.md, pitch/
```

## Licence

The borrowed parts are Apache-2.0, as noted above.
