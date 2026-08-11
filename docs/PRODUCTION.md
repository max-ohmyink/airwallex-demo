# Testing on production

Everything here charges **real money on real cards**. Sandbox test cards are
declined in production - `4035 5010 0000 0008` comes back as an invalid card.
Every check below is a genuine charge you then have to refund.

Read [Going live](../README.md#going-live) first.

> **Refunds are not built into this demo.** Refund from the dashboard
> (**Payments → find the payment → Refund**) or `POST /api/v1/pa/refunds/create`,
> immediately after each test.

> **Don't loop small charges on your own card.** Repeated tiny transactions from
> one card look exactly like card-testing fraud and can trip Airwallex's risk
> engine or your issuer. One pass per method is enough.

## Phase 0 - checks that cost nothing

**Confirm each method is actually activated.** The single most valuable check,
and it's free:

```bash
# api.airwallex.com, not api-demo
curl -s -X POST https://api.airwallex.com/api/v1/authentication/login \
  -H "x-client-id: $PROD_CLIENT_ID" -H "x-api-key: $PROD_API_KEY"

curl -s -H "Authorization: Bearer $TOKEN" \
  "https://api.airwallex.com/api/v1/pa/config/payment_method_types?transaction_currency=HKD&transaction_mode=oneoff&active=true&page_size=100"
```

Repeat per currency. Anything missing here will be missing from Drop-in, and no
front-end debugging will fix it - it's a dashboard/underwriting item.

**Check the prices.** `PRODUCT_CATALOG` ships at `0.01` / `0.02` / `0.03`, so a
full pass costs cents. If a method rejects the amount as below its minimum,
raise that product to `1.00` rather than lowering anything else.

**Delete `app/api/checkout/simulate/`** before this deploy.

## Phase 1 - verify the guards

On the deployed site: `/` shows the red **LIVE** badge, `POST
/api/checkout/simulate` returns 404 or 403, and `create-intent` succeeds -
which proves the production credentials work against `api.airwallex.com`.

## Phase 2 - per method

| Method | What you need | Steps |
|---|---|---|
| **Visa / Mastercard** | Your own real card | A **real** 3DS challenge from your bank may appear (real OTP, not `1234`). Statement shows it in 3-10 days. |
| **Google Pay** | Chrome + real card in your Google account | Leave the test-card allowlist group first, or Google may still offer test cards. |
| **Apple Pay** | Safari + real card in Wallet | [Its own section](#apple-pay-on-production) - the domain setup is redone from scratch. |
| **Alipay CN** | Real Alipay account (mainland) | CNY/HKD/USD intent → scan the QR in the Alipay app → confirm. |
| **Alipay HK** | Real AlipayHK account (HK phone) | HKD intent → scan with AlipayHK → confirm. |
| **WeChat Pay** | WeChat with payments enabled (CN/HK bank card bound) | Scan the QR in WeChat → confirm. |
| **FPS** | A Hong Kong bank account | HKD intent → scan in an HK banking app → confirm the amount there. |

Refund every one of them from the dashboard afterwards.

### Amount-triggered declines

Sandbox only - these do nothing in production. To reach them, temporarily set a
catalog price to the trigger amount, since the amount is computed server-side
and the client can't override it (which is the point).

| Trigger | Result |
|---|---|
| `80.51` with `5307 8373 6054 4518` | Insufficient funds (51) |
| `80.05` with `5307 8373 6054 4518` | Do not honor (05) |
| `80.59` with `4012 0003 0000 1003` | Suspected fraud (59) |
| `80.07` with `4012 0003 0000 1003` | Pick up card (07) |
| AUD + `20.41` / `20.42` / `20.43` | Google Pay / Apple Pay risk and auth declines |

The AUD rows need `"AUD"` added to `SUPPORTED_CURRENCIES` in
`lib/airwallex/cart.ts`.

---

## Apple Pay on production

Nothing from sandbox carries over - domain registration, the association file
and the merchant configuration are all per-environment. Budget an hour the first
time, mostly waiting on DNS and Safari caching.

**What you need**

- A **stable HTTPS hostname**. Not a free `trycloudflare.com` tunnel: the
  hostname changes on every restart and each new one must be registered again
  before the button renders. Deploy properly, or use a named tunnel with your
  own domain (`cloudflared tunnel route dns <name> shop.example.com`) or a
  reserved ngrok domain.
- **Safari on macOS or iOS** with a real card in Wallet. No test-card
  substitution in production - **the card in Wallet is really charged**.
- Apple Pay active in the Phase 0 check.

**Steps**

1. **Register the domain** in the production dashboard: **Payments → Payment
   methods → Apple Pay → Register domain**. Hostname only: `shop.example.com`.

2. **Serve that domain's association file.** Each registered domain gets its
   own. Put the whole contents in the deployment's env config as
   `APPLE_PAY_DOMAIN_ASSOCIATION=...` and redeploy.

3. **Prove it's reachable before touching Safari:**

   ```bash
   curl -i https://shop.example.com/.well-known/apple-developer-merchantid-domain-association
   ```

   Must be **200** with the raw body and no redirect. A `404` means the env var
   is unset in that environment - the route says so in the body. A `301`/`302`
   (usually www vs apex, or a CDN) fails Apple's check silently, so register
   whichever hostname actually serves the file.

4. **Complete the registration** in the dashboard, which fetches that URL.

5. **Pay** in Safari, then **refund it** straight away.

**When the button doesn't appear**, Drop-in hides it silently rather than
explaining. Work down this list:

| Check | How |
|---|---|
| Not Safari, or no card in Wallet | Chrome on macOS never shows it |
| Domain not registered, or a different hostname than the one being served | Compare against the exact host in the address bar |
| Association file not reachable | The `curl` in step 3 |
| Apple Pay not active on the account | Phase 0 check |
| Page not HTTPS | Apple requires TLS |

---

## What you cannot test from outside CN/HK

**Alipay CN, Alipay HK, WeChat Pay and FPS all need a real local account.**
There is no production equivalent of the sandbox wallet simulator. Realistic
options: have someone in CN/HK run one small payment each, ask your Airwallex
account manager to validate the configuration, or ship them and watch the first
real transaction closely - with **webhooks in place**, which for these four is
not optional.

Phase 0's activation check plus one successful card payment covers most of what
can go wrong at the integration level. The rest is account configuration that
Airwallex controls.

## Running production locally for a remote tester

For when someone in Hong Kong or mainland China needs to try the methods you
can't reach. They get a public HTTPS URL pointing at your laptop, running
against **production** - everything they pay is real. The QR methods work well
this way: the QR renders on their screen, they scan it with their own app, and
the page polls to `SUCCEEDED`.

```bash
# .env.local: production credentials + NEXT_PUBLIC_AIRWALLEX_ENV=prod
rm -rf .next          # NEXT_PUBLIC_* is inlined at build time
npm run build
npm start             # not `npm run dev` - HMR over a tunnel is slow and flaky
cloudflared tunnel --url http://localhost:3000
```

Open the URL yourself first and confirm the badge reads **LIVE**, then send it on.

- The tunnel URL is public - anyone with it can pay you. Stop the tunnel when
  the test is done.
- Free tunnel hostnames change on every restart, and **Apple Pay must be
  re-registered** against the new one.
- Your laptop is the server. Sleep or a Wi-Fi drop kills an in-flight payment;
  the money may still move while your page never sees the result.
- Default currency is already `HKD`, which is what an HK tester wants.

---

# Troubleshooting

## `CREATED` in Payment Activity, never `SUCCEEDED`

`CREATED` means the intent was created and **never confirmed** - nobody paid, no
money moved, and it will expire on its own.

The record appears the moment **Proceed to payment** is pressed, before Drop-in
even mounts, so its existence proves nothing about the payment. Every press
creates a **new** intent, so abandoned ones pile up; check whether a *different*
intent from the same session succeeded before investigating.

## Reading `latest_payment_attempt`

The app's `/api/checkout/verify` returns only `status`/`amount`/`currency`. For
the rest, call Airwallex directly:

```bash
set -a; . ./.env.local; set +a

TOKEN=$(curl -s -X POST https://api.airwallex.com/api/v1/authentication/login \
  -H "x-client-id: $AIRWALLEX_CLIENT_ID" -H "x-api-key: $AIRWALLEX_API_KEY" \
  | node -pe "JSON.parse(require('fs').readFileSync(0)).token")

curl -s -H "Authorization: Bearer $TOKEN" \
  https://api.airwallex.com/api/v1/pa/payment_intents/$INTENT_ID \
  | node -pe "JSON.stringify(JSON.parse(require('fs').readFileSync(0)),null,2)"
```

(Sandbox: `api-demo.airwallex.com` and sandbox keys. Mixing them gives a 401.)

`latest_payment_attempt: null` means no attempt ever reached Airwallex - the
shopper never got as far as paying. An `att_...` object means they did, and its
`status` plus `payment_method.type` carry the real reason.

Get `$INTENT_ID` from the dashboard, from the id printed under the payment
panel, or in the browser console:
`sessionStorage.getItem("airwallex-demo:pending-intent")`.

## AlipayHK shows 系統異常 / "system abnormal"

Alipay's catch-all, carrying no information. In order of likelihood:

1. **A sandbox QR scanned with the real app.** The sandbox QR points at
   `psp.ac.alipay.com/page/simulation-wallet/...`; the real app only talks to
   production and can't find the order. Scan with the phone **camera** instead,
   or use the sandbox panel. Check the badge on the page - `DEMO` means this.
2. **The intent died before the scan.** Cancelled or expired → the cashier
   resolves nothing. Keep the desktop tab open while scanning: closing it before
   pressing pay cancels the intent by design.
3. **Wrong wallet.** `alipaycn` and `alipayhk` are different apps and their QRs
   are not interchangeable. AlipayHK is HKD-only.
4. **Amount below the method's minimum.** Raise a product to `1.00` and retry.
5. **Alipay not fully onboarded** on the production account - Phase 0 check.

## `401 credentials_invalid` on login

The key pair doesn't match the host. Sandbox keys only work against
`api-demo.airwallex.com`, production keys only against `api.airwallex.com`, so
this nearly always means `NEXT_PUBLIC_AIRWALLEX_ENV` disagrees with the
credentials in `.env.local`. The thrown error names both. It also appears when
the Client ID and API Key come from different accounts - replace **both**.

## "Something went wrong. Please retry the payment." after a payment that worked

An intent can only be confirmed **once**, so pressing pay again on a paid intent
always errors. The form is hidden once a payment succeeds, and the `error` event
is verified against the server rather than believed, so this shouldn't be
reachable. If you see it, check the truth with `/api/checkout/verify`.

## The payment works but the page sits there

The result reaches the UI when Drop-in's `success` event does. Pressing confirm
also starts a watch that polls verify every 3s for 3 minutes and shows the
banner on its own. It only ever acts on `SUCCEEDED` - a declined card is left to
Drop-in's own inline retry. Every event is logged to the console with the intent
id, so you can see whether `ready` / `clickConfirmButton` / `success` fired.
`console.debug` is hidden unless the console's **Verbose** level is on.

## An abandoned QR stays pending

Expected. Leaving the page cancels an intent only *before* pay is pressed -
after that the QR may be on someone's phone, and `pagehide` can't tell a reload
or a redirect from giving up. Abandoned QRs expire on Airwallex's schedule.
Cancel one by hand with:

```bash
curl -X POST https://api.airwallex.com/api/v1/pa/payment_intents/$INTENT_ID/cancel \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"request_id":"'$(uuidgen)'","cancellation_reason":"abandoned"}'
```

Airwallex refuses to cancel an intent that already succeeded, which is the
behaviour you want.
