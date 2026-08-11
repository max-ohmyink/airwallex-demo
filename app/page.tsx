"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Payment } from "@airwallex/components-sdk";
import styles from "./page.module.css";
import {
  PRODUCT_CATALOG,
  SUPPORTED_CURRENCIES,
  DEFAULT_CURRENCY,
  COUNTRY_BY_CURRENCY,
  type SupportedCurrency,
} from "@/lib/airwallex/cart";
import { AIRWALLEX_ENV, IS_LIVE } from "@/lib/airwallex/config";

// Everything imported above is public: catalog data and the demo/prod switch.
// The secrets live in lib/airwallex/{auth,client}.ts, which no client file imports.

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

// Type-only, so it is erased at build time and pulls no SDK code into the
// bundle. Using the real SDK type makes a wrong option or event name a
// compile error instead of a runtime surprise.
type DropInElementInstance = Payment.DropInElementType;

// The SDK hides methods that don't support the intent's currency, so one list
// is correct for USD, HKD and CNY.
const PAYMENT_METHODS: Payment.PaymentMethodType[] = [
  "card",
  "applepay",
  "googlepay",
  "alipaycn",
  "alipayhk",
  "fps",
  "wechatpay",
];

// `fps` is listed even though it has no redirect flow: the error it returns
// ("payment method is not enabled") answers "why isn't FPS showing up?".
const LOCAL_METHODS = [
  { id: "alipaycn", label: "Alipay CN" },
  { id: "alipayhk", label: "Alipay HK" },
  { id: "wechatpay", label: "WeChat Pay" },
  { id: "fps", label: "FPS" },
];

// QR and redirect methods sit here while the shopper scans, so a non-SUCCEEDED
// status is not yet a failure.
const PENDING_STATUSES = ["REQUIRES_CUSTOMER_ACTION", "PENDING"];
const POLL_INTERVAL_MS = 2000;
const POLL_ATTEMPTS = 60; // ~2 minutes

const SUCCESS_WATCH_INTERVAL_MS = 3000;
const SUCCESS_WATCH_MS = 3 * 60 * 1000;

// Survives the redirect that mobile Alipay/WeChat flows take away from here.
const PENDING_INTENT_KEY = "airwallex-demo:pending-intent";

export default function CheckoutPage() {
  const [quantities, setQuantities] = useState<Record<string, number>>(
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
  // Both guard the unload handler below - see its comment.
  const leavingToProviderRef = useRef(false);
  const committedRef = useRef(false);

  const cartItems = useMemo(
    () =>
      PRODUCT_CATALOG.map((p) => ({ ...p, quantity: quantities[p.id] ?? 0 }))
        .filter((item) => item.quantity > 0),
    [quantities]
  );

  // Display only. The charge is recomputed server-side from the same catalog.
  const displayTotal = cartItems.reduce(
    (sum, item) => sum + item.price * item.quantity,
    0
  );

  function updateQuantity(productId: string, delta: number) {
    setQuantities((prev) => ({
      ...prev,
      [productId]: Math.max(0, (prev[productId] ?? 0) + delta),
    }));
  }

  // Airwallex rejections carry `code` + `message`. The code matters: the
  // message alone rarely distinguishes a bad card from a bad payload.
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
   * Polls our own server for the authoritative status until it stops being
   * pending. A client-side error is a hint, never proof of failure.
   *
   * ponytail: client-side polling. Webhooks are the real answer once a shopper
   * can pay after closing the tab - see "Going live" in README.md.
   */
  const verifyPayment = useCallback(async (
    intentId: string,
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

      setFinalStatus(data.status ?? "UNKNOWN");

      if (!PENDING_STATUSES.includes(data.status ?? "")) {
        const succeeded = data.status === "SUCCEEDED";
        // Drop the client-side error when the money actually moved.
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
   * Backstop for a payment that completes without Drop-in's `success` event
   * reaching us. One-way on purpose: only SUCCEEDED acts, so a declined card
   * is left to Drop-in's own inline error, which already offers a retry.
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
          // Transient blip - the next tick retries.
        }
      }, SUCCESS_WATCH_INTERVAL_MS);
    },
    [stopSuccessWatch, verifyPayment]
  );

  // Coming back from a redirect flow: React state is gone, the intent id isn't.
  useEffect(() => {
    const storedIntentId = sessionStorage.getItem(PENDING_INTENT_KEY);
    if (storedIntentId) verifyPayment(storedIntentId);
  }, [verifyPayment]);

  useEffect(() => stopSuccessWatch, [stopSuccessWatch]);

  /**
   * Cancel an intent the shopper abandoned before pressing pay, so none are
   * left sitting in CREATED.
   *
   * `pagehide` fires on reload and on leaving for a provider just as it does
   * on giving up, so both refs must veto: cancelling after pay was pressed is
   * what made AlipayHK answer "system abnormal" over a live QR. sendBeacon,
   * not fetch - fetch is cancelled on unload.
   *
   * ponytail: an abandoned QR therefore expires on Airwallex's own schedule.
   * Killing those needs a server that knows the shopper left (webhook + sweep).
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

      if (!response.ok) throw new Error("Failed to create payment intent");

      const data = (await response.json()) as IntentData;
      sessionStorage.setItem(PENDING_INTENT_KEY, data.id);
      setIntentData(data);
      setStatus("ready");
    } catch {
      setErrorMessage("Could not start checkout. Please try again.");
      setStatus("idle");
    }
  }

  // One Drop-in covers every method: card fields inline with a 3DS overlay,
  // wallets as their own buttons, Alipay/FPS/WeChat as a QR in the same box.
  useEffect(() => {
    if (!intentData || !dropInContainerRef.current) return;

    let cancelled = false;
    setDropInReady(false);

    async function mountDropIn() {
      const intent = intentData!;
      const { init, createElement } = await import("@airwallex/components-sdk");

      await init({ env: AIRWALLEX_ENV, enabledElements: ["payments"] });

      if (cancelled) return;

      const element = await createElement("dropIn", {
        intent_id: intent.id,
        client_secret: intent.client_secret,
        currency: intent.currency,
        methods: PAYMENT_METHODS,
        // Mandatory for both wallets.
        applePayRequestOptions: {
          countryCode: COUNTRY_BY_CURRENCY[intent.currency as SupportedCurrency],
        },
        googlePayRequestOptions: {
          countryCode: COUNTRY_BY_CURRENCY[intent.currency as SupportedCurrency],
        },
        // QR on desktop instead of bouncing to the mobile web flow.
        wechatpay: { desktopFlow: "webqr" },
      });

      if (cancelled || !element || !dropInContainerRef.current) {
        element?.destroy();
        return;
      }

      // mount() replaces the element, so listeners must be attached after it.
      element.mount(dropInContainerRef.current);
      dropInElementRef.current = element;

      // One line per event, so a stuck payment is answerable from a single
      // console screenshot.
      const trace = (name: string, detail?: unknown) =>
        console.debug(`Drop-in event: ${name}`, { intent_id: intent.id, detail });

      element.on("ready", () => trace("ready"));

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

      // Drop-in reports outcomes through events, not a single confirm()
      // promise - each method finishes differently.
      element.on("success", () => {
        trace("success");
        stopSuccessWatch();
        // Tear the form down first: an intent can only be confirmed once.
        dropInElementRef.current?.destroy();
        dropInElementRef.current = null;
        verifyPayment(intent.id);
      });

      element.on("error", (event) => {
        // Drop-in's own box says "Something went wrong" and nothing else.
        console.error("Airwallex Drop-in error:", event?.detail, {
          intent_id: intent.id,
        });
        // Ask the server rather than believing the event: a paid intent that
        // errors on a second confirm must stay succeeded.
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

  // Sandbox only: same payment in its redirect flow, so Alipay / WeChat Pay
  // can be clicked through on a laptop. Coming back, the poll above picks the
  // result up from sessionStorage.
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
        setErrorMessage(`${method} is QR-only. Its QR payload is: ${data.url}`);
        return;
      }

      leavingToProviderRef.current = true;
      window.location.href = data.url;
    } catch {
      setErrorMessage("Sandbox request failed.");
    } finally {
      setSimulating(false);
    }
  }

  // Once the payment has left the shopper's hands the form must go: a second
  // press on a consumed intent can only produce a misleading error. `failed`
  // keeps the form so a declined card can be retried.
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
              onChange={(e) => setCurrency(e.target.value as SupportedCurrency)}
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
              {/* Drop-in renders its own confirm button, so there is none here. */}
              <div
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
                        disabled={simulating}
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

          {/* Something to quote back, and to look up in the dashboard. */}
          {intentData && status !== "succeeded" && (
            <p className={styles.intentId}>{intentData.id}</p>
          )}

          <p className={styles.helperText}>
            See README.md for the sandbox test cards and per-method steps.
          </p>
        </section>
      </div>
    </main>
  );
}
