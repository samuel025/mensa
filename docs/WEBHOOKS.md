# Webhooks and notifications

Mensa's server can tell your server when money arrives, so you do not have to keep asking.

## Set the address

On the desk's **Virtual accounts** screen, or from your server with the desk's secret key:

```bash
curl -X PUT https://mensa-oorb.onrender.com/api/webhooks \
  -H "Authorization: Bearer <secret key>" -H "Content-Type: application/json" \
  -d '{"url":"https://your-shop.com/mensa"}'
```

The answer carries a **signing secret**, shown once. `POST /api/webhooks/test` sends a test message and `DELETE /api/webhooks` stops them.

## What you receive

```json
{ "id": "payment:41a4ca8b…", "type": "payment.received", "desk": "addr_test1…",
  "order": "ORDER-1042", "amount": "25000000", "unit": "…", "tx": "41a4ca8b…", "at": "2026-12-13T12:41:00Z" }
```

| `type` | When |
|---|---|
| `account.funded` | Money arrived at an order's address and is waiting to be collected |
| `payment.received` | A payment reached the desk: a checkout, a payment link or a collection |
| `ping` | You pressed the test button |

Amounts are in millionths. Answer with any 2xx. Otherwise it is sent again after 1, 5, 15, 60 and 240 minutes. The same event can arrive more than once, so act once per `id`.

## Check it is from us

Each message has a `mensa-signature: t=<seconds>,v1=<hex>` header, where `v1` is HMAC-SHA256 of `t + "." + body` with your signing secret. Reject a wrong signature or an old `t`. Before sending goods, also check the transaction on chain (`npm run verify`, see [EMBED.md](EMBED.md)).

## In the app

While a desk is open, a pop-up shows each payment received, and the browser can also notify you when the tab is in the background.

## Limits

- The server looks every 30 seconds, and the chain index adds a little delay.
- A free hosting plan puts the server to sleep when nobody uses it. Messages are then late, until something wakes it.
- If money is collected before the server has looked, only `payment.received` is sent.
- Only `https` addresses on the public internet. No email or SMS.
