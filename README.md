# Mensa

**The company wallet that says no to the wrong payment.**

Pay suppliers and get paid in stablecoins, with your rules built into the money. A payment that breaks a rule is not flagged for someone to notice later: the Cardano network rejects it.

**[Open the live app](https://mensapay.vercel.app)** · [Try the demo, no wallet](https://mensapay.vercel.app/#/demo) · [Demo shop](https://mensapay.vercel.app/shop.html) · [Pitch (PDF)](docs/pitch/Mensa-pitch.pdf)

Runs on Cardano's **preprod** test network with a mock USDCx, so nothing here is real money. No wallet is needed to look around; the first load can take a minute.

[![Mensa's home page: a payment is checked against the desk's rules](docs/images/home.png)](https://mensapay.vercel.app)

*The home page shows the idea in one picture: an invoice for 50 USDCx, two of three approvers, and every rule ticked before the supplier is paid. (An illustration with sample figures.)*

**Team:** Xuell, a solo entry by Samuel ([@samuel025](https://github.com/samuel025)).

## The problem

Stablecoin payments are fast and final. There is no bank to call and no undo. Yet many teams protect that money with one shared key, a spreadsheet and a "looks good" in chat.

- **One changed address** on an invoice sends the money to a stranger. Business email fraud cost victims reporting to the FBI [$3 billion in 2025](https://www.ic3.gov/AnnualReport/Reports/2025_IC3Report.pdf).
- **Approvals live in email**, and nothing stops a payment that skipped them.
- **Finance finds out at month end**, after the money has left.
- **Getting paid is manual**: someone matches transfers to orders by hand.

**Why now:** the AlphaGrowth DeFi audit quoted in the hackathon kick-off scores Cardano 43.8 out of 100 for multisig and treasury tools. Mensa is a business smart account and team treasury built to close that gap.

## What you get

**Pay with guard rails**
- You choose who approves and how many must agree, for example 2 of 3.
- Money goes only to suppliers on your list, and only up to your daily limit.
- Each approver sees the real payment checked against the invoice before signing.
- Pay one supplier, or up to 20 from a CSV file in one transaction.
- Every payment carries its invoice's fingerprint, so anyone with the file can prove it was paid.

**Get paid without chasing**

<img src="docs/images/checkout.png" alt="A checkout for 25 USDCx: connect a wallet, or send to an address made for this order" width="380" align="right">

- Send a **payment link**; it marks itself paid.
- Put a [**checkout button**](docs/EMBED.md) on your website with one script.
- Let buyers **just send money**: each order gets [its own address](spec/virtual_account.md), no wallet to connect. The money can only go into your desk, and Mensa moves it there for you.
- Your shop is told by [**webhook**](docs/WEBHOOKS.md), and you see a pop-up in the app.
- Your server makes order addresses with a secret key that cannot move money.

*Pictured: a buyer's checkout. It names the order and price, gives an address made for that order only, then waits. The buyer sends from any Cardano wallet; Mensa collects the money and marks the order paid.*

**Stay in control**
- Make a desk from the browser in a few steps, with no command line.
- Change suppliers, limits and approvers; pause; withdraw everything and close.
- Share the administrator, so rule changes need several people.
- Anyone can check a payment, without our server or database.

<br clear="right">

## Try it for real

1. Set a Cardano wallet (Lace or Eternl) to **preprod** and get test ADA from the [Cardano faucet](https://docs.cardano.org/cardano-testnets/tools/faucet).
2. Connect it on [the live app](https://mensapay.vercel.app/#/start), open the wallet menu and choose **Get test USDCx** (1,000 mock USDCx).
3. Make a desk (about 160 test ADA, mostly returned when you close it), put some USDCx in, add a supplier and pay them.

## See it in three minutes

No wallet, no test money, nothing to install.

To click through the whole product first, open the [demo](https://mensapay.vercel.app/#/demo): it is simulated in your browser, so nothing in it is on the blockchain. The links below are real.

1. [The public treasury](https://mensapay.vercel.app/#/treasury): the rules on the demo desk, read from the chain, and its payments.
2. [Check one payment](https://mensapay.vercel.app/#/verify?tx=985fa9b410118737e1e6a3ca8225b83d5baae5fed40e463befa3cb665e2d1173): approvals, supplier, fee and receipt, from the chain alone.
3. [Check money sent to an order's own address](https://mensapay.vercel.app/#/verify?tx=da75e6ca2577cc25a7447c23c638d957bf26544467dbe5e3e064ed077372cccb&d=addr_test1wr93fxtyvs0xrft5cxayq29pq8dkjn4thxkm80hspjt5juqd96jzu): the buyer only sent money, and the live server moved it into the desk.
4. [Check a batch payment](https://mensapay.vercel.app/#/verify?tx=3208b95505790501fe9cad233c913c1d450c8882cb6dac04edc19f7c7bca446d): three suppliers in one transaction.
5. [A desk with two currencies](https://mensapay.vercel.app/#/treasury?d=addr_test1wqseeu9lxpljsg54v6mxxnsxf6uprxy2qjy9kxfyxcp7mucl9pcpv).

## Rules the chain enforces

| Rule | What gets rejected |
|---|---|
| Approvals | Fewer signatures than the desk requires |
| Supplier list | Money to an address that is not listed |
| Currency list | Any other token leaving the wallet |
| Daily limit | Spending over the cap, or a false running total |
| Network fee ceiling | A transaction fee above the limit |
| Starter fee | A supplier payment without 0.5% to Mensa |
| [Business fee](spec/plan_fee.md) | Less than 0.1%, or the first payment in 30 days without 149 USDCx |
| [Collection fee](spec/collection_fee.md) | Money paid in without 0.5% to Mensa (the administrator tops up free) |
| [Order address](spec/virtual_account.md) | Money at an order's address going anywhere but its desk, less 0.5% |

A desk can hold two currencies, each with its own limit and fee. The full specification is in [`spec/`](spec/).

**The administrator** can change the rules and close the desk, so these rules bind payments, not the administrator. Sharing that role between several people is the protection. See [known limits](#known-limits).

## How it works

```
register invoice ──► build the payment ──► approvers check and sign ──► chain runs every rule
                                                                         pass: paid, with receipt
                                                                         fail: rejected

getting paid ──► buyer transfers to the order's address ──► relayer collects into the desk ──► paid
                                                                                webhook tells the shop
```

The server stores invoices, collects signatures, watches for payments and sends webhooks. It holds no key that can move a desk's money, and approvers do not rely on it for what they are signing. Its one key is the **relayer's**, a small wallet with only ADA for network fees: it sends the collection anyone could send, and the contract decides where the money goes.

## Run it

You need [`just`](https://just.systems), Node 22.13+, [Aiken](https://aiken-lang.org) v1.1.24, and for the devnet tests `npm install -g @bloxbean/yaci-devkit`.

```bash
just build    # contracts, library and web app
just test     # every test, including end to end on a local devnet (about 13 minutes)
```

**The app against preprod, in one command:**

```bash
just -f frontend/Justfile preprod     # then open http://127.0.0.1:5173
```

Connect a browser wallet set to preprod. No key is needed. To use your own provider, copy [`frontend/.env.example`](frontend/.env.example) to `frontend/.env.local`:

| Provider | Settings |
|---|---|
| Koios (default) | `VITE_PROVIDER=koios`; `VITE_PROVIDER_KEY` is optional and stays in the backend |
| Blockfrost | `VITE_PROVIDER=blockfrost`, `VITE_PROVIDER_KEY=<project id>` (visible in the browser) |

**Local devnet:** `just -f devnet/Justfile dev`, then `cd off-chain && npm run server` and `just -f frontend/Justfile dev`.

**Deploy your own to preprod:** in `off-chain/`, run `npm run preprod:wallets` (fund the addresses it prints), then `preprod:status`, then `preprod:deploy`. Hosting is described in [`docs/DEPLOY.md`](docs/DEPLOY.md).

## Deployed on preprod

The demo desk, from [`deployments/preprod.json`](deployments/preprod.json). Deployment transactions and every run are in [`docs/PREPROD.md`](docs/PREPROD.md).

| Contract | Script address | Script hash / policy id |
|---|---|---|
| Smart Wallet (spend address) | `addr_test1wrucyxr06e3adj3h3w7dmplfy5pv6rkfmvap5dneclqxyvqjqzeqw` | `f982186fd663d6ca378bbcdd87e92502cd0ec9db3a1a3679c7c06230` (wallet policy: mints the wallet NFT, name `WALLET`) |
| Settings (approver set, 2 of 3) | `addr_test1wp8363k7tz5d4lsafk3n5ykxk2fn5sthynmk3xq5ldywn4q65haly` | `4f1d46de58a8dafe1d4da33a12c6b2933a417724f7689814fb48e9d4` (settings policy, token `SETTINGS`) |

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

Newer rules are on their own desks:

| Desk | Wallet | What was run |
|---|---|---|
| Collection fee | `addr_test1wr93fxtyvs0xrft5cxayq29pq8dkjn4thxkm80hspjt5juqd96jzu` (`collection_fee` script `bd4b93129d2f89942695ed44340ae36ff14470b8913ce6e662969e57`) | [A customer pays 100 in](https://mensapay.vercel.app/#/verify?tx=07ba28915c7bf3a7d171b4f1bddf9099278752051365664f70b83232cc268edd&d=addr_test1wr93fxtyvs0xrft5cxayq29pq8dkjn4thxkm80hspjt5juqd96jzu): 99.50 to the desk, 0.50 fee |
| Business plan | `addr_test1wz2j6qhe0pklvdqtj2fjxcfqalsa27vthhzhyv9e4y6jk7sl4tqvl` (`plan_fee` script `312d67b5036a6686e66aa366fb39cfdb63c3d9cdb51ed070478d80a1`) | [First payment of the month](https://mensapay.vercel.app/#/verify?tx=ea2a4a929db1434de7ff618961881a42129fafc84126736d9230178128f30343&d=addr_test1wz2j6qhe0pklvdqtj2fjxcfqalsa27vthhzhyv9e4y6jk7sl4tqvl): fee 149.10 |
| Two currencies | `addr_test1wqseeu9lxpljsg54v6mxxnsxf6uprxy2qjy9kxfyxcp7mucl9pcpv` | Payments in both, each with its own fee |
| Order address (`virtual_account`): one script per order; here order `VA-MXLX1SF5` on the collection desk | `addr_test1wr7aad9xn3524kqqy4ccg7amp0sfkgt2502egysv4egxnfg59tnt2` (script `fddeb4a69c68aad8002571847bbb0be09b216aa3d594120cae5069a5`) | [6 sent, collected by the live relayer](https://mensapay.vercel.app/#/verify?tx=da75e6ca2577cc25a7447c23c638d957bf26544467dbe5e3e064ed077372cccb&d=addr_test1wr93fxtyvs0xrft5cxayq29pq8dkjn4thxkm80hspjt5juqd96jzu): 5.97 to the desk, 0.03 fee |

## Business model

| Plan | Price |
|---|---|
| Starter | 0.5% of each supplier payment, no subscription |
| Business | 0.1% of each supplier payment, plus 149 USDCx in any month with payments |
| Getting paid (both plans) | 0.5% of money paid in, taken from the seller's side |

The chain collects the fees inside the transactions, so there is no billing system. Collecting from an order address costs our relayer about 0.73 test ADA, and the same transaction pays our treasury 1.2 ADA (sent along by the buyer) plus the fee. Business is cheaper above about 37,250 USDCx of payments a month. The code is open source, so someone could deploy their own with other rates; the fee pays for the hosted service and support.

## What is new and what is borrowed

Built on the [ContractsLibrary](https://github.com/input-output-hk/contracts-library-aiken) Smart Wallet (Apache-2.0), used as a dependency.

**Borrowed**
- Smart Wallet, Settings, supplier and currency allow-lists, multisig and bindings (ContractsLibrary, unmodified).
- `off-chain/test-support/devnet.ts` and `fixtures.ts`, from the library's tests (attributed in the files).
- The project layout, `giftcard` example and Justfiles, from `cardano-init` (the first commit, unchanged).

**Adapted**
- The library's ADA spending limit, into a cap on a token: `asset_spending_period_limit` (attributed in the file).

**New**
- Validators: `asset_spending_period_limit`, `treasury_fee`, `plan_fee`, `collection_fee`, `virtual_account`, with 100 tests.
- Off-chain: desk building and deployment, rule and team changes, batch and deposit transactions, the server, the transaction decoder, the audit lookup and the independent verifier.
- The whole web app, the checkout button and demo shop, the shared administrator and wallet sign-in.

Design choices and their reasons are in [`docs/DECISIONS.md`](docs/DECISIONS.md).

## Status

Working on preprod and tested end to end on a local devnet: 105 Aiken tests (100 ours), 127 off-chain tests and 12 web app tests.

Payments, payment links, batch payment, rule and team changes, sign-in, the collection fee, the checkout button, the Business plan, paying by plain transfer to an order address and closing a desk have all been used with a real wallet. The live server has delivered webhooks to a public test address. Details are in [`docs/STATUS.md`](docs/STATUS.md).

## Planned

Not built yet.

- **Virtual accounts:** other currencies.
- **Checkout:** refunds, more currencies, and no extra ADA for buyers.
- **Cash-out** to naira, cedi and so on through a licensed partner.
- **Plans:** change plan on an existing desk; accounting export, supplier records and priority support for Business.
- **Approval rules by amount.**
- **Going live:** real USDCx, mainnet and an independent audit.

## Known limits

- **Not audited, test network only.** The token is a mock; the library release is a preview.
- **The administrator is powerful.** It can remove rules, or close the desk and take the money, avoiding fees. Share the role.
- **The chain does not stop an invoice being paid twice.** The app warns, but that is not a wallet rule.
- **A desk needs test ADA:** about 160 to make one (205 with two currencies), of which about 115 is a deposit you get back on closing. Payments also use a few ADA each.
- **Automatic collection needs the server:** it uses a small fee wallet (`npm run relayer:new`, then set `RELAYER_MNEMONIC`). Without it, or while the server sleeps, someone presses **Collect**.
- **Some exchanges** cannot send to order addresses.
- **Webhooks can be late** if the free server is asleep.
- **One payment at a time.** Two built from the same state cannot both succeed.
- **The server is a convenience.** Without a Postgres database it forgets requests and payments in progress on restart. Anyone who knows a desk's address can read its saved names and requests.

The full list is in [`docs/LIMITS.md`](docs/LIMITS.md), and the threats in [`docs/SECURITY.md`](docs/SECURITY.md).

## Layout

```
on-chain/    Aiken validators and tests (writes blueprint/plutus.json)
off-chain/   MeshJS library, payment builder, backend, audit, decoder, tests
frontend/    Vite + React web app
devnet/      Yaci DevKit devnet and smoke test
deployments/ Public records of the preprod desks
spec/        Specification
docs/        EMBED, WEBHOOKS, PREPROD, STATUS, LIMITS, SECURITY, DEPLOY, DECISIONS, pitch/
```

## Licence

The borrowed parts are Apache-2.0, as noted above.
