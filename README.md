# Digital Bundle Store

A working multi-product storefront: customers browse a catalog of gift
cards / mobile top-ups, pay with PayPal, and get fulfilled automatically
via Reloadly. Built on Tier 1 self-serve APIs only — no partnership
applications required. Includes a real SQLite database, idempotent
order handling, PayPal webhook verification, and top-up phone number
collection.

## Run it (works immediately, zero setup)

```bash
npm install
npm start
```

Open **http://localhost:3000**. The banner at the top will say
`PayPal: demo mode` / `Fulfillment: demo mode` / webhook not
configured — that's expected until you add real keys. The entire
purchase flow (catalog → cart → checkout → fulfillment) works right
now using safe fake data, so you can test the actual experience before
any real money or real products are involved.

## What's in this version

- **Real database** (`services/db.js`, SQLite via `better-sqlite3`) —
  every order is written to `data.sqlite` and survives a server
  restart. No more losing order history.
- **Idempotent capture** — if the capture endpoint is called twice for
  the same order (client retry, network hiccup, or the webhook and the
  browser both firing), the second call returns the *same* stored
  result instead of double-charging or double-issuing a gift card
  code. Tested directly: calling capture twice returns the identical
  fulfillment code both times.
- **PayPal webhook verification** (`/api/paypal/webhook`) — a second,
  independent confirmation path. If the customer's browser closes
  right after paying but before `onApprove` finishes, PayPal will
  still hit this endpoint directly and fulfillment happens anyway. The
  signature is cryptographically verified against PayPal's API before
  anything is trusted — see `verifyWebhookSignature` in
  `services/paypal.js`.
- **Top-up phone collection** — the checkout form now shows phone
  number fields automatically when a top-up product is in the cart,
  and the backend rejects the order if they're missing. Verified: a
  top-up request without a phone number is rejected with a 400 before
  it ever reaches PayPal.

## Going live — in order

### 1. PayPal
1. Create a **Sandbox** app at
   https://developer.paypal.com/dashboard/applications first — test
   with fake money before touching real money.
2. Copy `.env.example` to `.env`, fill in `PAYPAL_CLIENT_ID` /
   `PAYPAL_CLIENT_SECRET`.
3. Test a full purchase using a PayPal sandbox buyer account (under
   Sandbox > Accounts in the dashboard).
4. When ready, set `PAYPAL_ENV=live` and swap in your live
   credentials. Real payments now land in your real PayPal account —
   the one you cash out via your Ooredoo PayPal-to-USD method.

### 2. PayPal webhook (do this before going fully live)
1. In the PayPal developer dashboard, go to **Webhooks**, add one
   pointing at `https://yourdomain.com/api/paypal/webhook`.
2. Subscribe it to the `PAYMENT.CAPTURE.COMPLETED` event.
3. Copy the Webhook ID it gives you into `.env` as
   `PAYPAL_WEBHOOK_ID`.
4. This **requires a public HTTPS URL** — it will not work against
   `localhost`. Use a real host (see step 4 below) or a tunnel tool
   like `ngrok` for testing.

### 3. Reloadly
1. Sign up at https://api.reloadly.com — self-serve, no application
   review.
2. Create an app, grab separate Client ID/Secret for **Gift Cards**
   and **Top-ups** (they're different credentials).
3. Add to `.env`, test in `RELOADLY_ENV=sandbox` first.
4. **Before enabling top-up sales for real**: call
   `reloadly.listOperators(countryCode)` to get real operator IDs for
   the countries you're serving, and set `reloadlyOperatorId` on the
   relevant product(s) in `server.js`. Right now that field is
   undefined, which will make live top-up orders fail — this is
   intentional, so you don't accidentally sell top-ups you can't
   actually deliver yet.
5. Once gift card keys are live, replace `MOCK_CATALOG` with the
   result of `reloadly.listGiftCardProducts()` — `/api/products`
   already calls this automatically once keys are present.

### 4. Host it somewhere real
This needs HTTPS and a public domain for both PayPal live mode and the
webhook to work — Render, Railway, Fly.io, or a small VPS all work.
`localhost` only works for demo-mode testing.

### 5. Money flow (your part, not code)
Customer pays in USD via PayPal → lands in your PayPal business
account → you move it out via your existing Ooredoo PayPal-to-USD
arrangement. The app only needs valid PayPal API credentials to accept
payment; it doesn't need to know anything about your cash-out step.

## Still worth doing before scaling up

- **Rate limiting** on `/api/paypal/create-order` — nothing currently
  stops someone from spamming order creation.
- **Input validation** on phone numbers (currently accepts any string)
  and email format.
- **Admin view** for looking up orders — right now you'd query
  `data.sqlite` directly (see the query example below).
- **Retry/alerting on FAILED fulfillments** — currently a failed
  Reloadly call just gets logged into the order's `fulfillments_json`
  as `status: 'FAILED'`; nothing notifies you to manually resolve it.

## Looking up orders directly

```bash
node -e "
const db = require('better-sqlite3')('data.sqlite');
console.log(db.prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT 20').all());
"
```

## File structure

```
server.js               — routes: catalog, PayPal create/capture, webhook, fulfillment
services/paypal.js       — PayPal OAuth, order create/capture, webhook signature verification
services/reloadly.js     — Reloadly OAuth, gift card + top-up ordering
services/db.js           — SQLite persistence layer (orders table)
public/index.html        — storefront page (now includes phone number fields)
public/app.js            — cart logic, PayPal button rendering, phone field handling
public/style.css         — styling
.env.example             — copy to .env and fill in real keys
data.sqlite              — created automatically on first run, holds all order data
```
