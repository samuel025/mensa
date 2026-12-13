# Virtual accounts (`virtual_account`)

An address for one order. A buyer sends the desk's main currency to it from any wallet, with no contract call and no datum. The money can then move only into that desk, less the collection fee.

## Parameters

`wallet`, `wallet_token_name` (the desk), `treasury`, `asset_policy`, `asset_name`, `fee_bps` (50), `account_id` (the order id as bytes). Each order therefore has its own script and address, which anyone can recompute from the desk's record and the order id. No key is needed to create one, and none can spend from it.

## Spending rule

Anyone may spend an account. With `held` what its inputs carry and `fee = floor(held × fee_bps / 10000)` of the currency, the transaction must:

1. spend the desk's wallet output (the one with its NFT) and create it again;
2. add at least `held − fee` of the currency to it;
3. pay the treasury at least `fee`;
4. add every other token in the account to the desk, and the account's ADA less 2 ADA;
5. spend no other script than the desk and this account.

Together, 2 and 3 account for all of `held`, so whoever collects gets back no more than they bring. 5 stops one payment into the desk from settling two accounts.

The desk's own `Deposit` rules run as for any deposit; on a desk with `collection_fee` the one fee output satisfies both. The collection transaction carries the order id in the deposit metadata, so `npm run verify -- <tx> --order <id> --amount <n>` checks it.

## Money arriving is not an order settled

The script says where money may go, **not how much an order costs**. It does not know the amount, so a buyer can send too little, too much or several times. Whoever fulfils the order must check it:

- An order is settled only when what has reached **the desk** for it covers its amount. Money waiting at the address does not count.
- Which order a collection pays is decided by the account address the money left, never by the order id in the metadata alone. Anyone can collect, and could write another order's id there; such a transaction settles no order (`noteIsHonest`, used by the app, the webhooks and `npm run verify`).
- Webhooks carry `expected` and `settled` for orders that have an account, and `account.funded` is never settled.

## Who may ask the server for an address

The address depends only on the desk and the order id, and money there can only reach the desk, so a payer may ask for one with no sign-in:

- **Payment link** (`POST /api/requests/:id/account`): the order is the request's id and the price is the stored request's.
- **Checkout window** (`POST /api/accounts/checkout`): the link can be edited by anyone, so **no price is stored** (`"0"`). Nothing is called settled for it until the desk, with its key or a signed-in person, creates the same order with a price. At most 300 such addresses per desk.

The server watches a desk's newest 500 accounts.

## The relayer

With `RELAYER_MNEMONIC` set, the server collects by itself. The relayer is an ordinary wallet holding only ADA for network fees. It has no rights in any script: it can send the same collection anyone can, so whoever holds its key can lose its ADA and nothing else.

- Every 30 seconds it looks at the order addresses and sends at most one collection, since each spends the desk's one wallet output.
- It leaves amounts under 1.00 for a person, and waits 3 minutes before trying an address again.
- On preprod a collection cost it 0.73 ADA (network fee plus what is needed to make the fee output), and the fee output paid Mensa's treasury 1.2 ADA. So the relayer is topped up from the treasury from time to time.
- Without it, or when it is out of ADA or the server is asleep, money waits and **Collect into desk** still works.

## Trust and limits

- The server computes and lists addresses. A shop that does not want to trust it can recompute one with `virtualAccountAddress(desk, order)`.
- A desk's secret key only creates accounts. Lists of accounts (order ids, amounts, addresses) are readable by anyone who knows the desk's address.
- Collecting is a transaction someone must send and pay the network fee for. Anyone may; the server does it when a relayer is set up (below).
- An account holding only ADA or some other token stays as it is until the desk's currency arrives there too.
- Some exchanges do not send to contract addresses.
- Main currency only.

## Tests

12 Aiken tests in `on-chain/lib/mensa/virtual_account_logic.test.ak`, and a devnet test (`off-chain/src/deploy/virtualAccount.integration.test.ts`) with a plain send, a refused theft and a collection.
