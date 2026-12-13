# Preprod: what is deployed and what was run

## The demo desk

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

## Live runs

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

Both accepted payments above, and the earlier desk's payments, pass the independent verifier from the chain alone (`npm run verify -- <transaction id>`, see [status](STATUS.md)). The desk was redeployed once for the limit-change work, so the older payments sit on the previous desk, whose record is kept in `deployments/archive/`: 100 USDCx `edbd32f081fc5bf28fff2cdf2b8f479dcab398f7550888c54d6187ddffc38f84`, 50 USDCx `28bb5f455deaa83aacf7ec4bb8810ad25ab128ea164a692f1ea2cb4b5bb0fdfd`, and a 25 USDCx payment `7cebc842eaa70d5e6a3f9437f152c891bc6243bcd74688af4453b2e68ae9e562` made from the web app with a real browser wallet (it still verifies: `npm run verify -- 7cebc842… --record ../deployments/archive/preprod-first-desk.json`).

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

### Order addresses (virtual accounts)

On the collection desk. Each order has its own `virtual_account` script; money was sent to it with an ordinary transfer and then collected into the desk.

| Order | Order address | Collection | Collected by |
|---|---|---|---|
| `VA-MXLT4M76` | `addr_test1wrgnqy26rzzrqg8554025lq7sh967jx7030wm3v732pa09q5v2dav` | `6ac174825b7f2d06a9d51d1d70d77d9523c6d611249b87fca854fe77783a131a` | the app, stand-in wallet |
| `VA-MXLUT5A8` | `addr_test1wztcwuk59llysnhmrxjxrl0hkhyusv7gmgqu224tn64z3gc76c5g7` | `c5b3c283824c524ba19c5a14b652c07051bd585a2a5995363eb517b2fefa2982` | a relayer on a developer machine |
| `VA-MXLX1SF5` | `addr_test1wr7aad9xn3524kqqy4ccg7amp0sfkgt2502egysv4egxnfg59tnt2` | `da75e6ca2577cc25a7447c23c638d957bf26544467dbe5e3e064ed077372cccb` | the live server's relayer |

Relayer wallet (fee ADA only): `addr_test1qr5qtre6qru3eagta2y2l2rrd2nrr9a9szlknuul0v5ml40pu26kztx2vaqalvd70se0mx2wql0f4c72fsvt427nkm4scult8u`
