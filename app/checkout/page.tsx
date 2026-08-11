"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Payment } from "@airwallex/components-sdk";
import styles from "./checkout.module.css";
import {
  PRODUCT_CATALOG,
  SUPPORTED_CURRENCIES,
  DEFAULT_CURRENCY,
  COUNTRY_BY_CURRENCY,
  type SupportedCurrency,
} from "@/lib/airwallex/cart";
import { AIRWALLEX_ENV, IS_LIVE } from "@/lib/airwallex/config";

// NOTE: PRODUCT_CATALOG / currency data are plain public product data, and
// config.ts holds only the (public) demo-vs-prod switch - all safe to import
// into client code. All *secret* Airwallex config (Client ID, API key) lives
// only in lib/airwallex/auth.ts and lib/airwallex/client.ts, which are never
// imported from this file or any other "use client" file.

type Quantities = Record<string, number>;

type PaymentStatus =
  | "idle"
  | "creating_intent"
  | "ready"
  | "pending"
  | "verifying"
  | "succeeded"
  | "failed";

interface IntentData {
  id: string;
  client_secret: string;
  currency: string;
}

// The Drop-in element instance returned by createElement('dropIn'). This is a
// type-only import, so it is erased at build time and pulls no SDK code into
// the bundle - the runtime import below stays dynamic. Using the real SDK
// type (rather than a hand-written one) is deliberate: it is what makes a
// wrong option or event name a compile error instead of a runtime surprise.
type DropInElementInstance = Payment.DropInElementType;

// Every method we want offered. The SDK hides the ones that don't support the
// intent's currency, so this same list is correct for USD, HKD and CNY - no
// per-currency branching needed.
const PAYMENT_METHODS: Payment.PaymentMethodType[] = [
  "card",
  "applepay",
  "googlepay",
  "alipaycn",
  "alipayhk",
  "fps",
  "wechatpay",
];

// Local payment methods the sandbox panel can drive through their redirect
// flow. `fps` is listed because the error you get back ("payment method is not
// enabled") is the answer to "why isn't FPS showing up?".
const LOCAL_METHODS = [
  { id: "alipaycn", label: "Alipay CN" },
  { id: "alipayhk", label: "Alipay HK" },
  { id: "wechatpay", label: "WeChat Pay" },
  { id: "fps", label: "FPS" },
];

// QR / redirect methods sit in REQUIRES_CUSTOMER_ACTION and then PENDING while
// the shopper scans, so a non-SUCCEEDED status is not yet a failure.
const PENDING_STATUSES = ["REQUIRES_CUSTOMER_ACTION", "PENDING"];
const POLL_INTERVAL_MS = 2000;
const POLL_ATTEMPTS = 60; // ~2 minutes

// Backstop for a payment that completes without the SDK's `success` event
// reaching us. Longer than the poll above because it starts the moment the
// shopper presses pay, and a QR method can take a while to be scanned.
const SUCCESS_WATCH_INTERVAL_MS = 3000;
const SUCCESS_WATCH_MS = 3 * 60 * 1000;

// Survives the redirect that mobile WeChat/Alipay flows take away from this
// page - without it you'd come back to an empty cart and never see the result.
const PENDING_INTENT_KEY = "airwallex-demo:pending-intent";

export default function CheckoutPage() {
  const [quantities, setQuantities] = useState<Quantities>(
    Object.fromEntries(PRODUCT_CATALOG.map((p) => [p.id, 1]))
  );
  const [currency, setCurrency] = useState<SupportedCurrency>(DEFAULT_CURRENCY);
  const [status, setStatus] = useState<PaymentStatus>("idle");
  const [intentData, setIntentData] = useState<IntentData | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [finalStatus, setFinalStatus] = useState<string | null>(null);
  const [dropInReady, setDropInReady] = useState(false);
  const [simulating, setSimulating] = useState(false);

  const dropInContainerRef = useRef<HTMLDivElement>(null);
  const dropInElementRef = useRef<DropInElementInstance | null>(null);
  const successWatchRef = useRef<number | null>(null);
  // Set just before we send the browser to a payment provider on purpose, so
  // the unload handler below doesn't read that as the shopper giving up.
  const leavingToProviderRef = useRef(false);
  // True from the moment the shopper presses pay. After that the payment is
  // out of our hands - a QR is on a phone, or a redirect is in flight - and
  // leaving this page no longer means "gave up".
  const committedRef = useRef(false);

  const cartItems = useMemo(
    () =>
      PRODUCT_CATALOG.map((p) => ({
        ...p,
        quantity: quantities[p.id] ?? 0,
      })).filter((item) => item.quantity > 0),
    [quantities]
  );

  // Client-side total is for display only. The amount actually charged is
  // always recomputed server-side in /api/checkout/create-intent from the
  // same catalog, so a tampered client value here can't change the charge.
  const displayTotal = cartItems.reduce(
    (sum, item) => sum + item.price * item.quantity,
    0
  );

  function updateQuantity(productId: string, delta: number) {
    setQuantities((prev) => {
      const next = Math.max(0, (prev[productId] ?? 0) + delta);
      return { ...prev, [productId]: next };
    });
  }

  // Airwallex rejections are plain objects carrying `code` + `message`
  // (e.g. code 'invalid_argument' with a generic "Invalid input..." message).
  // Surfacing the code matters: the message alone is often too vague to tell a
  // bad card number from a bad confirm payload.
  function describeError(error: unknown): string {
    const awError =
      typeof error === "object" && error !== null
        ? (error as { code?: string; message?: string })
        : {};
    const base =
      (error instanceof Error ? error.message : awError.message) ??
      "Payment was declined or could not be completed.";
    return awError.code ? `${base} (${awError.code})` : base;
  }

  /**
   * Polls our own server for the authoritative status. QR and redirect methods
   * stay pending for a while, so this keeps checking rather than calling the
   * first non-SUCCEEDED read a failure.
   *
   * ponytail: client-side polling. Webhooks are the real answer once a shopper
   * can pay after closing the tab - see "Going live" in README.md.
   */
  const verifyPayment = useCallback(async (
    intentId: string,
    // Shown only if the server says this did NOT succeed. A client-side error
    // is a hint about what went wrong, never proof that it did.
    clientErrorMessage?: string
  ) => {
    setStatus("verifying");

    for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
      let data: { status?: string };
      try {
        const response = await fetch("/api/checkout/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ intent_id: intentId }),
        });
        data = (await response.json()) as { status?: string };
      } catch {
        setErrorMessage("Could not verify payment status.");
        setStatus("failed");
        sessionStorage.removeItem(PENDING_INTENT_KEY);
        return;
      }

      // We only ever trust this server-verified status, never the raw
      // client-side event, for deciding success vs. failure.
      setFinalStatus(data.status ?? "UNKNOWN");

      if (!PENDING_STATUSES.includes(data.status ?? "")) {
        const succeeded = data.status === "SUCCEEDED";
        // Discard the client-side error when the money actually moved - this is
        // the case that used to show "retry the payment" over a paid order.
        setErrorMessage(succeeded ? null : (clientErrorMessage ?? null));
        setStatus(succeeded ? "succeeded" : "failed");
        sessionStorage.removeItem(PENDING_INTENT_KEY);
        return;
      }

      setStatus("pending");
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }

    setErrorMessage(
      "Still waiting on the shopper after 2 minutes. The payment may yet " +
        "complete - in production a webhook would tell you."
    );
    setStatus("failed");
  }, []);

  const stopSuccessWatch = useCallback(() => {
    if (successWatchRef.current !== null) {
      clearInterval(successWatchRef.current);
      successWatchRef.current = null;
    }
  }, []);

  /**
   * Safety net for a payment that completes without Drop-in's `success` event
   * reaching us - the bug where a paid order left the page looking untouched
   * until the shopper refreshed.
   *
   * Deliberately one-way: only SUCCEEDED acts. A declined card sits in
   * REQUIRES_PAYMENT_METHOD and Drop-in already shows its own inline error with
   * a working retry, so this must never turn that into a banner of ours. It
   * exists purely so a *completed* payment can't look like nothing happened.
   */
  const startSuccessWatch = useCallback(
    (intentId: string) => {
      stopSuccessWatch();
      const startedAt = Date.now();

      successWatchRef.current = window.setInterval(async () => {
        if (Date.now() - startedAt > SUCCESS_WATCH_MS) {
          stopSuccessWatch();
          return;
        }
        try {
          const response = await fetch("/api/checkout/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ intent_id: intentId }),
          });
          const data = (await response.json()) as { status?: string };
          if (data.status !== "SUCCEEDED") return;

          stopSuccessWatch();
          dropInElementRef.current?.destroy();
          dropInElementRef.current = null;
          verifyPayment(intentId);
        } catch {
          // Transient network blip - the next tick tries again.
        }
      }, SUCCESS_WATCH_INTERVAL_MS);
    },
    [stopSuccessWatch, verifyPayment]
  );

  // Coming back from a redirect flow: React state is gone, but the intent id
  // isn't. Pick the result up where we left off.
  useEffect(() => {
    const storedIntentId = sessionStorage.getItem(PENDING_INTENT_KEY);
    if (storedIntentId) verifyPayment(storedIntentId);
  }, [verifyPayment]);

  // Never leave a poll running behind us.
  useEffect(() => stopSuccessWatch, [stopSuccessWatch]);

  /**
   * Leaving the checkout page before the shopper has pressed pay cancels the
   * intent, so nothing is left sitting in CREATED waiting on someone who
   * already walked away.
   *
   * `pagehide`, not `beforeunload`: Safari and mobile browsers skip
   * beforeunload on tab close. sendBeacon, not fetch: fetch is cancelled when
   * the page unloads, sendBeacon is queued by the browser and still delivered.
   *
   * Two things must NOT be cancelled, because `pagehide` cannot tell them from
   * abandonment - it fires on reload and on navigating to a payment provider
   * just the same:
   *   - committedRef: pay was pressed. The QR is on someone's phone, or a
   *     redirect is in flight. Cancelling here is what made AlipayHK answer
   *     "system abnormal" - it resolved an order we had just killed.
   *   - leavingToProviderRef: our own redirect to the sandbox wallet.
   *
   * PENDING_INTENT_KEY doubles as the "still in flight" marker - verifyPayment
   * clears it on every terminal status, so a paid intent is never touched here.
   *
   * ponytail: post-commit abandonment is therefore NOT cancelled - a QR nobody
   * scans expires on Airwallex's own schedule. Killing those needs a server
   * that knows the shopper is gone (webhook + a sweep), not an unload handler.
   */
  useEffect(() => {
    const cancelOnLeave = () => {
      if (committedRef.current || leavingToProviderRef.current) return;
      const intentId = sessionStorage.getItem(PENDING_INTENT_KEY);
      if (!intentId) return;

      sessionStorage.removeItem(PENDING_INTENT_KEY);
      navigator.sendBeacon(
        "/api/checkout/cancel",
        JSON.stringify({ intent_id: intentId })
      );
    };

    window.addEventListener("pagehide", cancelOnLeave);
    return () => window.removeEventListener("pagehide", cancelOnLeave);
  }, []);

  async function startCheckout() {
    setErrorMessage(null);
    setFinalStatus(null);
    setStatus("creating_intent");

    try {
      const response = await fetch("/api/checkout/create-intent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currency,
          items: cartItems.map((item) => ({
            productId: item.id,
            quantity: item.quantity,
          })),
        }),
      });

      if (!response.ok) {
        throw new Error("Failed to create payment intent");
      }

      const data = (await response.json()) as IntentData;
      sessionStorage.setItem(PENDING_INTENT_KEY, data.id);
      setIntentData(data);
      setStatus("ready");
    } catch (error) {
      setErrorMessage("Could not start checkout. Please try again.");
      setStatus("idle");
    }
  }

  // Mount the Drop-in Element into our own container div once we have an
  // intent. Card stays inline (3DS renders as an in-page overlay); the QR
  // methods render their code in the same box.
  useEffect(() => {
    if (!intentData || !dropInContainerRef.current) return;

    let cancelled = false;
    setDropInReady(false);

    async function mountDropIn() {
      const intent = intentData!;
      const { init, createElement } = await import(
        "@airwallex/components-sdk"
      );

      // env comes from lib/airwallex/config.ts, which reads the single
      // NEXT_PUBLIC_AIRWALLEX_ENV var the server uses too. Nothing to change
      // here when going live.
      await init({ env: AIRWALLEX_ENV, enabledElements: ["payments"] });

      if (cancelled) return;

      const element = await createElement("dropIn", {
        intent_id: intent.id,
        client_secret: intent.client_secret,
        currency: intent.currency,
        methods: PAYMENT_METHODS,
        // countryCode is mandatory for both wallets.
        applePayRequestOptions: {
          countryCode: COUNTRY_BY_CURRENCY[intent.currency as SupportedCurrency],
        },
        googlePayRequestOptions: {
          countryCode: COUNTRY_BY_CURRENCY[intent.currency as SupportedCurrency],
        },
        // Show a QR code on desktop instead of bouncing to the mobile web
        // flow - it keeps the whole test on one page.
        wechatpay: { desktopFlow: "webqr" },
      });

      if (cancelled || !element || !dropInContainerRef.current) {
        element?.destroy();
        return;
      }

      // Mount BEFORE attaching listeners. Airwallex's own Drop-in example does
      // it in this order, and doing it the other way round is the likeliest
      // reason `success` once never reached this page - handlers registered
      // against an element that mount() then replaced.
      element.mount(dropInContainerRef.current);
      dropInElementRef.current = element;

      // One line per event, so a stuck payment is answerable from a single
      // console screenshot instead of a guessing round.
      const trace = (name: string, detail?: unknown) =>
        console.debug(`Drop-in event: ${name}`, {
          intent_id: intent.id,
          detail,
        });

      element.on("ready", () => trace("ready"));

      // The backstop: from the moment the shopper commits, our own server
      // decides when this is done, whether or not `success` ever arrives.
      element.on("clickConfirmButton", () => {
        trace("clickConfirmButton");
        committedRef.current = true;
        startSuccessWatch(intent.id);
      });

      element.on("cancel", () => {
        trace("cancel");
        stopSuccessWatch();
        setStatus("ready");
      });

      // Drop-in reports every method's outcome through events - unlike the
      // Card Element there is no single confirm() to await, because Apple Pay,
      // Google Pay and the QR methods each finish differently.
      element.on("success", () => {
        trace("success");
        stopSuccessWatch();
        // Tear the form down before verifying so it can't be submitted again
        // during the round-trip - an intent can only be confirmed once.
        dropInElementRef.current?.destroy();
        dropInElementRef.current = null;
        verifyPayment(intent.id);
      });
      element.on("error", (event) => {
        // Drop-in renders its own generic "Something went wrong" box, which
        // says nothing useful. The detail carries the real code - log it so a
        // remote tester can screenshot the console instead of guessing.
        console.error("Airwallex Drop-in error:", event?.detail, {
          intent_id: intent.id,
        });

        // Never treat a client-side event as proof of failure. Ask the server:
        // a paid intent that errors on a second confirm must stay "succeeded",
        // not flip to a red banner over money that already moved.
        verifyPayment(intent.id, describeError(event?.detail?.error));
      });
      setDropInReady(true);
    }

    mountDropIn().catch(() => {
      setErrorMessage("Could not load the payment form.");
    });

    return () => {
      cancelled = true;
      stopSuccessWatch();
      dropInElementRef.current?.destroy();
      dropInElementRef.current = null;
      setDropInReady(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intentData]);

  // Sandbox only: confirm this intent with a local payment method in its
  // redirect flow and send the browser to the provider's sandbox wallet
  // simulator, where you tap "Pay" as a fake shopper. Lets Alipay / WeChat Pay
  // be tested without an Alipay or WeChat account and without being in
  // mainland China or Hong Kong. Coming back, the poll above picks up the
  // result from sessionStorage.
  async function openSandboxWallet(method: string) {
    if (!intentData) return;
    setErrorMessage(null);
    setSimulating(true);

    try {
      const response = await fetch("/api/checkout/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ intent_id: intentData.id, method }),
      });
      const data = (await response.json()) as {
        url?: string;
        navigable?: boolean;
        error?: string;
      };

      if (!response.ok || !data.url) {
        setErrorMessage(data.error ?? "Could not start the sandbox flow.");
        return;
      }

      if (!data.navigable) {
        // QR-only methods (FPS) hand back a deep link, not a web page.
        setErrorMessage(`${method} is QR-only. Its QR payload is: ${data.url}`);
        return;
      }

      // Deliberate navigation, not an abandoned checkout - don't let the
      // pagehide handler cancel the intent we're on our way to pay.
      leavingToProviderRef.current = true;
      window.location.href = data.url;
    } catch {
      setErrorMessage("Sandbox request failed.");
    } finally {
      setSimulating(false);
    }
  }

  const busy = status === "verifying" || status === "pending";

  // Once the payment has left the shopper's hands, the form must go. The intent
  // is already consumed, so a second press can only produce Drop-in's generic
  // "Something went wrong" on top of a payment that actually worked.
  // `failed` deliberately keeps the form so a declined card can be retried.
  const showPaymentForm = !["verifying", "pending", "succeeded"].includes(status);

  return (
    <main className={styles.page}>
      <h1 className={styles.title}>
        Demo Shop{" "}
        <span className={IS_LIVE ? styles.badgeLive : styles.badgeDemo}>
          {IS_LIVE ? "LIVE" : "DEMO"}
        </span>
      </h1>
      <p className={styles.subtitle}>
        Card, Apple Pay, Google Pay, Alipay, FPS and WeChat Pay through a single
        Airwallex Drop-in Element. Which ones appear depends on the currency.
      </p>

      <div className={styles.layout}>
        <section className={styles.card}>
          <h2>Your cart</h2>
          {PRODUCT_CATALOG.map((product) => (
            <div key={product.id} className={styles.cartItem}>
              <div>
                <div className={styles.itemName}>{product.name}</div>
                <div className={styles.itemMeta}>
                  {product.price.toFixed(2)} {currency}
                </div>
              </div>
              <div className={styles.stepper}>
                <button
                  type="button"
                  className={styles.stepperButton}
                  onClick={() => updateQuantity(product.id, -1)}
                  disabled={status !== "idle"}
                >
                  &minus;
                </button>
                <span>{quantities[product.id] ?? 0}</span>
                <button
                  type="button"
                  className={styles.stepperButton}
                  onClick={() => updateQuantity(product.id, 1)}
                  disabled={status !== "idle"}
                >
                  +
                </button>
              </div>
            </div>
          ))}

          <div className={styles.currencyRow}>
            <label htmlFor="currency">Pay in</label>
            <select
              id="currency"
              value={currency}
              disabled={status !== "idle"}
              onChange={(e) =>
                setCurrency(e.target.value as SupportedCurrency)
              }
            >
              {SUPPORTED_CURRENCIES.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </div>
          <p className={styles.helperText}>
            HKD offers the most methods (Alipay HK, FPS, WeChat Pay). CNY adds
            Alipay CN. USD is card and wallets only.
          </p>

          <div className={styles.totalRow}>
            <span>Total</span>
            <span>
              {displayTotal.toFixed(2)} {currency}
            </span>
          </div>
        </section>

        <section className={styles.card}>
          <h2>Payment</h2>

          {status === "idle" && (
            <button
              type="button"
              className={styles.payButton}
              onClick={startCheckout}
              disabled={cartItems.length === 0}
            >
              Proceed to payment
            </button>
          )}

          {status !== "idle" && showPaymentForm && (
            <>
              {/* Single mount point for the Airwallex Drop-in Element. It
                  renders its own confirm button, so there is no Pay button
                  of ours here. */}
              <div
                id="airwallex-dropin-element"
                ref={dropInContainerRef}
                className={styles.paymentElementContainer}
              />

              {!dropInReady && (
                <p className={styles.helperText}>Loading payment methods...</p>
              )}

              {!IS_LIVE && dropInReady && status === "ready" && (
                <div className={styles.simulateBox}>
                  <div className={styles.simulateTitle}>
                    Sandbox: pay without an Alipay / WeChat account
                  </div>
                  <p className={styles.helperText}>
                    Drop-in shows these as a QR code, which needs a phone. These
                    buttons run the same payment in its redirect flow instead:
                    you land on the provider&apos;s sandbox wallet simulator,
                    tap Pay there, and come back here.
                  </p>
                  <div className={styles.simulateButtons}>
                    {LOCAL_METHODS.map(({ id, label }) => (
                      <button
                        key={id}
                        type="button"
                        className={styles.secondaryButton}
                        onClick={() => openSandboxWallet(id)}
                        disabled={busy || simulating}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {errorMessage && (
            <div className={`${styles.banner} ${styles.bannerError}`}>
              {errorMessage}
            </div>
          )}

          {status === "pending" && (
            <div className={`${styles.banner} ${styles.bannerPending}`}>
              Waiting for the shopper to complete the payment... (status:{" "}
              {finalStatus})
            </div>
          )}

          {status === "succeeded" && (
            <div className={`${styles.banner} ${styles.bannerSuccess}`}>
              Payment successful! Verified status: {finalStatus}
            </div>
          )}

          {status === "failed" && finalStatus && (
            <div className={`${styles.banner} ${styles.bannerError}`}>
              Payment failed. Verified status: {finalStatus}
            </div>
          )}

          {/* Gives a remote tester something to quote back, and you something
              to look up with /api/checkout/verify or in the dashboard. */}
          {intentData && status !== "succeeded" && (
            <p className={styles.intentId}>{intentData.id}</p>
          )}

          <p className={styles.helperText}>
            See README.md for the sandbox test cards and step-by-step
            instructions for each payment method.
          </p>
        </section>
      </div>
    </main>
  );
}
