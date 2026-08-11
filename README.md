# Airwallex Checkout Demo (Next.js)

Taking payments **on your own page** with Airwallex's Drop-in Element
(`@airwallex/components-sdk`) - card, Apple Pay, Google Pay, Alipay CN,
Alipay HK, FPS and WeChat Pay through one component.

Deep production material lives in [docs/PRODUCTION.md](docs/PRODUCTION.md).

## Setup

```bash
npm install
cp .env.local.example .env.local   # then fill in your sandbox Client ID / API Key
npm run dev
```

Open http://localhost:3000 - that's the shop. It shows a grey **DEMO** badge;
production turns it into a red **LIVE** one.

Credentials: Airwallex **sandbox** dashboard → **Developer → API keys**.

```bash
npm test        # cart / currency self-check, stdlib test runner, no framework
npm run build   # type-checks Drop-in options against the real SDK types
```

## Environment variables (`.env.local`)

| Variable | Purpose |
|---|---|
| `AIRWALLEX_CLIENT_ID` / `AIRWALLEX_API_KEY` | Secrets. Server-only - **never** prefix with `NEXT_PUBLIC_`. |
| `NEXT_PUBLIC_AIRWALLEX_ENV` | `demo` or `prod`. The only environment switch. |
| `APPLE_PAY_DOMAIN_ASSOCIATION` | Apple Pay only - contents of the domain-association file. Blank otherwise. |

`NEXT_PUBLIC_AIRWALLEX_ENV` is public on purpose: "sandbox or production" is not
a secret, and the browser SDK's `init({ env })` needs it. One variable instead
of two means the server and browser cannot disagree about which environment
they're in. Any other value throws at startup rather than defaulting to sandbox.

## Architecture

```
Browser (/)                        Next.js API routes              Airwallex REST API
-----------                        ------------------              ------------------
Drop-in Element        --POST-->   /api/checkout/create-intent  --> POST /authentication/login
mounted in the page                (amount from a server-side       POST /pa/payment_intents/create
                                    catalog, never from the
                                    client)

element.on('success')  --POST-->   /api/checkout/verify         --> GET /pa/payment_intents/{id}
                                   (the real status, polled          3DS renders as an in-page
                                    while REQUIRES_CUSTOMER_          overlay; QR methods wait
                                    ACTION / PENDING)                 on the shopper

pagehide (before pay)  --beacon->  /api/checkout/cancel         --> POST /pa/payment_intents/{id}/cancel
```

Sandbox also has `/api/checkout/simulate`, which confirms an Alipay/WeChat
payment in its redirect flow so you can click through it on a laptop.

## How it works

- **Secrets never reach the browser.** Every Airwallex REST call happens in
  `app/api/**` through `lib/airwallex/{auth,client}.ts`, which run server-side
  only. The client sees an intent id and a client secret, nothing more.
- **The amount is always computed server-side** from a fixed catalog
  ([lib/airwallex/cart.ts](lib/airwallex/cart.ts)). The client sends product IDs
  and quantities, never a price. It does pick the **currency** - that decides
  which methods are offered - so that is checked against an allow-list.
- **One Drop-in Element covers every method.** Card fields inline with a 3DS
  overlay, wallets as their own buttons, Alipay/FPS/WeChat as a QR. The SDK
  hides anything the intent's currency doesn't support.
- **Drop-in reports through events** (`success` / `error` / `cancel`), not a
  single `confirm()` promise - each method finishes differently.
- **`success` is not proof of payment.** The client calls `/api/checkout/verify`,
  a server-to-server retrieve, and only then shows success. QR methods stay
  pending for a while, so verify is polled rather than read once.
- **Leaving before pressing pay cancels the intent**, so nothing is left in
  `CREATED`. After pay is pressed it is left alone - cancelling a live QR is
  what makes AlipayHK answer "system abnormal".

## Project structure

```
app/
  page.tsx                              The shop: cart + Drop-in (client component)
  page.module.css                       Its styles
  api/checkout/create-intent/route.ts   Creates the PaymentIntent server-side
  api/checkout/verify/route.ts          Re-fetches the real status
  api/checkout/cancel/route.ts          Cancels an abandoned intent
  api/checkout/simulate/route.ts        SANDBOX ONLY - redirect flow for Alipay/WeChat
  api/apple-pay-domain/route.ts         Serves the Apple Pay domain-association file
lib/airwallex/
  config.ts                             The one env switch: API base, SDK env, IS_LIVE
  auth.ts                               Login + in-memory token cache
  client.ts                             Authenticated fetch wrapper
  cart.ts                               Catalog, currency allow-list, totals
  cart.test.ts                          Self-check for the money path
  types.ts                              Shared types
next.config.mjs                         Rewrite for /.well-known/apple-developer-...
```

## Payment methods and currencies

Drop-in shows a method only if it supports the intent's currency **and** it is
activated on your account. A missing method is almost always one of those two.

| Method | Currencies here | To test in sandbox | Desktop flow |
|---|---|---|---|
| Card | USD, HKD, CNY | Test card numbers below | Inline fields, 3DS overlay |
| Apple Pay | USD, HKD, CNY | Safari + HTTPS + registered domain | Inline sheet |
| Google Pay | USD, HKD, CNY | Chrome + allowlisted Google account | Inline sheet |
| Alipay CN | USD, HKD, CNY | Sandbox panel - no account needed | QR code |
| Alipay HK | HKD | Sandbox panel - no account needed | QR code |
| WeChat Pay | USD, HKD, CNY | Sandbox panel - no account needed | QR code |
| FPS | HKD, CNY | Must be enabled by Airwallex first | QR only |

Check what your own account has, rather than guessing:

```bash
curl -s -X POST https://api-demo.airwallex.com/api/v1/authentication/login \
  -H "x-client-id: $AIRWALLEX_CLIENT_ID" -H "x-api-key: $AIRWALLEX_API_KEY"

curl -s -H "Authorization: Bearer $TOKEN" \
  "https://api-demo.airwallex.com/api/v1/pa/config/payment_method_types?transaction_currency=HKD&transaction_mode=oneoff&active=true&page_size=100"
```

---

# Testing in sandbox

Add products, pick a currency, click **Proceed to payment**.

## Cards

CVC and expiry can be anything (expiry just has to be in the future). Full list:
[Airwallex test card numbers](https://www.airwallex.com/docs/payments/test-and-go-live/test-card-numbers).

| Scenario | Card number | Result |
|---|---|---|
| Success (Visa) | `4035 5010 0000 0008` | `SUCCEEDED` |
| Success (Mastercard) | `5354 5631 3425 7854` | `SUCCEEDED` |
| 3DS challenge | `4012 0003 0000 0088` | OTP prompt - enter `1234` - then `SUCCEEDED` |
| 3DS failure | `4012 0003 0000 0013` | `FAILED` |
| Decline, any amount | `4646 4646 4646 4644` | `FAILED` |

The green banner's status comes from our server calling Retrieve
PaymentIntent, not from the browser.

> Sandbox treats amounts of the form `8x.xx` as **error triggers**. Token prices
> cap the cart at `1.20` so it can't happen here, but with realistic prices a
> success card failing for no reason is usually a total that drifted into 80-89.
> The amount-specific decline codes are in
> [docs/PRODUCTION.md](docs/PRODUCTION.md#amount-triggered-declines).

## Alipay CN / Alipay HK / WeChat Pay

**No Alipay or WeChat account needed, and you don't have to be in CN/HK.** Both
providers run a sandbox wallet simulator - a web page where you tap "Pay".

Drop-in's desktop flow is a QR code, which needs a phone. The dashed **"Sandbox:
pay without an Alipay / WeChat account"** panel runs the same payment in its
redirect flow instead:

1. Pick a currency (HKD covers all three; Alipay HK is HKD-only).
2. **Proceed to payment**, wait for Drop-in.
3. Click **Alipay CN**, **Alipay HK** or **WeChat Pay** in the panel.
4. Tap Pay in the simulator, come back, and the page resumes polling.

To scan the QR with a phone instead, use the **camera**, not the Alipay app -
the app talks to production and can't see a sandbox order.

## FPS

QR-only, no redirect flow, so the sandbox panel can't drive it. On a fresh
account clicking **FPS** returns `The payment method is not enabled
(payment_method_not_allowed)` - you have to request it from Airwallex, there's
no self-serve toggle. Once enabled (HKD/CNY) it renders as a QR that a shopper
scans in a Hong Kong banking app.

## Google Pay

Works on plain `http://localhost` in Chrome - no tunnel.

Join the [Google Pay test-card allowlist](https://groups.google.com/g/googlepay-test-mode-stub-data)
first (free, automatic) and Google's fake cards appear in the sheet. Skipping it
charges nothing either - in demo mode Airwallex substitutes a test card
server-side - but real cards in the sheet make for a nervier test.

## Apple Pay

The fiddly one. **Will not render on `http://localhost`** - it needs HTTPS on a
hostname registered with Airwallex. Safari and a card in Wallet are required;
there is no way around an Apple device.

```bash
cloudflared tunnel --url http://localhost:3000    # or: ngrok http 3000
```

1. Register that hostname (no scheme, no trailing slash) in the dashboard:
   **Payments → Payment methods → Apple Pay → Register domain**.
2. Paste the domain-association file it gives you into `.env.local` as
   `APPLE_PAY_DOMAIN_ASSOCIATION=...` and restart.
3. Verify before touching Safari - this is where most failures are:
   ```bash
   curl -i https://<host>/.well-known/apple-developer-merchantid-domain-association
   ```
   Must be **200** with the raw body. A `404` means the env var is unset; a
   `301`/`302` fails Apple's check silently.
4. Open the tunnel URL in Safari and pay. In demo mode Airwallex substitutes a
   test card server-side, so a real card in Wallet is never charged.

Free tunnel hostnames rotate on every `cloudflared` restart and each new one has
to be registered again - that's the error you'll hit most. Production setup is
separate and documented in
[docs/PRODUCTION.md](docs/PRODUCTION.md#apple-pay-on-production).

---

# Going live

## 1. Flip the config - no code changes

```diff
- NEXT_PUBLIC_AIRWALLEX_ENV=demo
- AIRWALLEX_CLIENT_ID=<sandbox client id>
- AIRWALLEX_API_KEY=<sandbox api key>
+ NEXT_PUBLIC_AIRWALLEX_ENV=prod
+ AIRWALLEX_CLIENT_ID=<production client id>
+ AIRWALLEX_API_KEY=<production api key>
+ APPLE_PAY_DOMAIN_ASSOCIATION=<production domain-association file>
```

The API host, the SDK's `env`, the simulate route's 403 and the UI badge all
follow from that one variable.

> **Rebuild, not restart.** `NEXT_PUBLIC_*` is inlined at build time. Vercel,
> Netlify and a Docker build do this for you; locally you need `rm -rf .next`,
> or the page keeps saying `DEMO`.

Then confirm: `/` shows the red **LIVE** badge, the sandbox panel is gone, and
`POST /api/checkout/simulate` returns 403.

## 2. Dashboard work, per method

Each method is activated separately on the production account and several need
underwriting with a lead time. A method missing from Drop-in in production is
almost always this, or the wrong currency. Apple Pay needs its production
domain registered - sandbox registrations do not carry over. Google Pay needs
the live merchant configuration; demo runs Google's TEST environment.

## 3. Known gaps - deliberate, not oversights

1. **Webhooks stop being optional.** A shopper can pay a QR after closing the
   tab and the polling here will miss it. Verify Airwallex's signature and treat
   the webhook as the source of truth for fulfilment.
2. **Delete `app/api/checkout/simulate/`.** It's env-guarded, but the safest
   sandbox-only route is one that isn't deployed.
3. **The token cache is in-memory** and only safe for a single instance.
4. **Add idempotency** if your UI lets the shopper press pay twice.
5. **Real per-currency pricing.** The catalog charges the same number in USD,
   HKD and CNY.

Then read [docs/PRODUCTION.md](docs/PRODUCTION.md) before charging anything -
production means real money on real cards, and sandbox test cards are declined
there.
