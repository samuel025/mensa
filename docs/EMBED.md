# Taking payments on your own site

A shop or any other site can have buyers pay into a desk without sending them to Mensa first. Demo: <https://mensapay.vercel.app/shop.html> (a made-up shop, test network).

## Add the button

```html
<script src="https://mensapay.vercel.app/embed.js"></script>
<button id="pay">Pay with USDCx</button>
<script>
  document.getElementById("pay").onclick = () =>
    Mensa.pay({
      desk: "addr_test1…",   // your desk's wallet address
      amount: "25.00",       // in the desk's main currency
      order: "ORDER-1042",   // yours, unique; letters, numbers, . _ - (60 at most)
      onPaid: ({ tx }) => { /* show thanks, send tx to your server */ },
    });
</script>
```

A Mensa window opens with that amount. The buyer connects a wallet and signs a deposit into your desk. It is a window and not a frame inside your page, because wallet extensions often do not work inside a frame.

The desk receives the amount less the 0.5% [collection fee](../spec/collection_fee.md). The buyer also pays the network fee and about 1.2 ADA that travels with the Mensa fee. A desk made before the collection fee takes the whole amount.

## Check the payment on your server

**Do not ship on `onPaid` alone.** The buyer's browser can say anything, and can change the amount in the window's address. Before sending goods, check the transaction against the order:

```bash
# the desk's record, once
curl -s https://mensa-oorb.onrender.com/api/deployments/<desk address> | jq .record > desk.json

# for each payment (in off-chain/): exit code 0 only when it pays this order at least this much
npm run verify -- <tx> --record desk.json --order ORDER-1042 --amount 25.00
```

It reads the chain through Koios, not Mensa. Use a new order id for every order and accept each transaction once.

## Paying without connecting a wallet

The checkout window also offers **Send from any wallet instead**: it shows an address for that order, and the window reports `paid` once the money reaches the desk. Anyone can edit a checkout link, so no price is recorded for such an address and its webhooks carry `settled: null`. Check the amount yourself, or create the account first with your secret key ([spec](../spec/virtual_account.md)).

To be told rather than to ask, set up [webhooks](WEBHOOKS.md).

## Not included yet

Refunds (a refund is an ordinary payment from the desk, so the buyer's address must be on its supplier list) and currencies other than the desk's main one.
