# Airwallex Embedded Checkout Demo (Next.js)

A minimal demo showing how to take card payments **directly on your own page**
using Airwallex.js's **Card Element** (`@airwallex/components-sdk`) against
the **sandbox** environment - with no redirect to any Airwallex-hosted page.

## Architecture

```
Browser (/checkout)                  Next.js server (API routes)          Airwallex API
------------------                   ---------------------------          -------------
Card Element (Airwallex.js)  --POST-->  /api/checkout/create-intent  --->  POST /authentication/login
mounted inline in the page               (amount computed from a           POST /pa/payment_intents/create
                                          server-side catalog, never
                                          trusted from the client)

cardElement.confirm()                                                      (3DS challenge, if any, renders
  resolves in-page, no redirect                                            as an in-page overlay/iframe)

               --POST-->  /api/checkout/verify        --->  GET /pa/payment_intents/{id}
                            (re-fetches the *real* status
                             from Airwallex before we ever
                             tell the customer "success")
```

Key points:

- The Airwallex **Client ID and API Key never reach the browser**. Every call
  to Airwallex's REST API happens inside `app/api/**` and
  `lib/airwallex/{auth,client}.ts`, which run only on the server.
- The **charge amount is always computed server-side** from a fixed product
  catalog (`lib/airwallex/cart.ts`). The client only ever sends product IDs +
  quantities - never a price - so a tampered request can't change what gets
  charged.
- Confirmation goes through the Element instance: `cardElement.confirm({
  intent_id, client_secret })`. `@airwallex/components-sdk` has **no
  module-level `confirmPaymentIntent()` export** - that was the older
  `airwallex-payment-elements` package. The equivalent here is either
  `element.confirm()` or `payments.confirmPaymentIntent()` on the object
  returned by `init()` (which requires passing `element` in the payload).
- After the client-side `confirm()` call resolves, the client
  does **not** treat that as proof of payment. It calls our own
  `/api/checkout/verify`, which does a server-to-server **Retrieve
  PaymentIntent** call to get the authoritative status before the UI shows
  "success."
- The Card Element is mounted into a single `<div id="airwallex-card-element">`
  on `/checkout` and any 3D Secure challenge is handled by the SDK as an
  in-page overlay - the browser never navigates away from `/checkout`.

## Getting sandbox credentials

1. Sign up / log in at the Airwallex sandbox dashboard.
2. Make sure you're in your **Sandbox** account (not production).
3. Go to **Developer -> API keys** and generate/copy your **Client ID** and
   **API Key**.
4. These map to `AIRWALLEX_CLIENT_ID` / `AIRWALLEX_API_KEY` below.

## Setup

```bash
npm install
cp .env.local.example .env.local
# then edit .env.local and fill in your sandbox Client ID / API Key
npm run dev
```

Open http://localhost:3000/checkout.

## Environment variables (`.env.local`)

```
AIRWALLEX_CLIENT_ID=your_sandbox_client_id
AIRWALLEX_API_KEY=your_sandbox_api_key
AIRWALLEX_ENV=demo
```

`AIRWALLEX_ENV=demo` is the sandbox environment. See "Going to production"
below for what to change when you're ready to go live.

## Testing the flow

The demo shop has 3 fake products. Add some to the cart, click **Proceed to
payment**, then fill in the Card Element with one of Airwallex's official
**sandbox test cards**.

Taken from Airwallex's
[Test card numbers](https://www.airwallex.com/docs/payments/test-and-go-live/test-card-numbers)
page. **CVC and expiry can be anything** (expiry just has to be a future date).

| Scenario | Card number | Amount | Expected result |
|---|---|---|---|
| Successful payment | `4035 5010 0000 0008` | Any (avoid `$8x.xx`) | `SUCCEEDED` |
| 3DS challenge, then success | `4012 0003 0000 0088` | Any (avoid `$8x.xx`) | OTP prompt - enter `1234` - then `SUCCEEDED` |
| 3DS frictionless success | `4012 0003 0000 0005` | Any (avoid `$8x.xx`) | `SUCCEEDED`, no challenge shown |
| 3DS authentication failure | `4012 0003 0000 0013` | Any | Authentication fails, `FAILED` |
| Decline - insufficient funds (code 51) | `5307 8373 6054 4518` | Exactly **80.51** | `FAILED` |
| Decline - do not honor (code 05) | `2223 0000 1018 1375` | Exactly **80.05** | `FAILED` |
| Decline - risk engine | `4646 4646 4646 4644` | Any | `FAILED` |

> **Watch the cart total.** In sandbox, Airwallex treats amounts of the form
> `$8x.xx` as **error triggers**. Two of this demo's cart combinations land in
> that band - 1x Keyboard + 1x USB-C Hub = `$83.50`, and 2x Mouse + 2x USB-C
> Hub = `$87.98`. If a success card fails unexpectedly, check the total first
> and change a quantity to move out of `$80-89`.

> **Note:** Airwallex can change these numbers over time. If a card stops
> behaving as described, re-check the docs page linked above.

To test each path:

1. **Success** - enter `4035 5010 0000 0008`, any future expiry, any CVC,
   click **Pay**. You should see a green "Payment successful! Verified
   status: SUCCEEDED" banner. That status came from our server calling
   Retrieve PaymentIntent, not from the browser alone.
2. **Decline** - set the cart total to exactly `80.51` and use
   `5307 8373 6054 4518` (or use `4646 4646 4646 4644` at any amount, which
   the risk engine declines). You should see a red failure banner with the
   verified `FAILED` status.
3. **3D Secure** - enter `4012 0003 0000 0088`, click **Pay**. An
   authentication challenge should appear as an overlay/iframe on top of the
   same page (no new tab, no redirect). Enter OTP `1234`. Completing it
   returns you to `/checkout` with the verified result.

## Project structure

```
app/
  page.tsx                          Landing page -> link to /checkout
  checkout/page.tsx                 Cart + embedded Card Element (client component)
  api/checkout/create-intent/route.ts   Creates the PaymentIntent server-side
  api/checkout/verify/route.ts          Re-fetches the real PaymentIntent status
lib/airwallex/
  config.ts                         Sandbox vs. production API base URL
  auth.ts                           Login + in-memory access token cache
  client.ts                         Authenticated fetch wrapper for the Airwallex API
  cart.ts                           Server-side product catalog + total calculation
  types.ts                          Shared TypeScript types
```

## Going to production

When you're ready to move off sandbox:

1. In `.env.local` (or your hosting provider's env config), set
   `AIRWALLEX_ENV=prod` and replace `AIRWALLEX_CLIENT_ID` /
   `AIRWALLEX_API_KEY` with your **production** credentials.
   - `lib/airwallex/config.ts` already switches the API base URL between
     `api-demo.airwallex.com` and `api.airwallex.com` based on this variable.
2. In `app/checkout/page.tsx`, change `init({ env: 'demo' })` to
   `init({ env: 'prod' })` (both spots are marked with a `TODO(production)`
   comment). Consider driving this from a `NEXT_PUBLIC_AIRWALLEX_ENV` env var
   since it isn't secret.
3. The access token cache in `lib/airwallex/auth.ts` is in-memory and only
   safe for a single server instance. If you deploy multiple instances,
   replace it with a shared cache (e.g. Redis) so they don't all hit the
   login endpoint independently.
4. This demo does not implement Airwallex webhooks. For production, add a
   webhook endpoint that verifies Airwallex's signature and treats it as the
   final source of truth for order fulfillment, in addition to (or instead
   of) the synchronous verify call used here.
5. Add idempotency handling around retried checkout submissions if your UI
   allows the user to click "Pay" more than once.

## Security notes already built in

- `client_secret` is never logged to the console (dev or prod).
- Client ID / API Key are read only from `process.env` in server-only files
  and are never prefixed with `NEXT_PUBLIC_`.
- The client never dictates the amount charged - it's always recomputed
  server-side in `create-intent` from `lib/airwallex/cart.ts`.
- The client's own read of the payment result is never trusted; final status
  always comes from the server's `verify` call.
