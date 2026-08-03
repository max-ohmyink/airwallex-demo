"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Payment } from "@airwallex/components-sdk";
import styles from "./checkout.module.css";
import { PRODUCT_CATALOG, CURRENCY } from "@/lib/airwallex/cart";

// NOTE: PRODUCT_CATALOG / CURRENCY are plain public product data, safe to
// import into client code. All *secret* Airwallex config (Client ID, API
// key) lives only in lib/airwallex/auth.ts and lib/airwallex/client.ts,
// which are never imported from this file or any other "use client" file.

type Quantities = Record<string, number>;

type PaymentStatus =
  | "idle"
  | "creating_intent"
  | "ready"
  | "confirming"
  | "verifying"
  | "succeeded"
  | "failed";

interface IntentData {
  id: string;
  client_secret: string;
}

// The card element instance returned by createElement('card'). This is a
// type-only import, so it is erased at build time and pulls no SDK code into
// the bundle - the runtime import below stays dynamic. Using the real SDK
// type (rather than a hand-written one) is deliberate: it is what makes a
// wrong confirm call a compile error instead of a runtime surprise.
type CardElementInstance = Payment.CardElementType;

export default function CheckoutPage() {
  const [quantities, setQuantities] = useState<Quantities>(
    Object.fromEntries(PRODUCT_CATALOG.map((p) => [p.id, 1]))
  );
  const [status, setStatus] = useState<PaymentStatus>("idle");
  const [intentData, setIntentData] = useState<IntentData | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [finalStatus, setFinalStatus] = useState<string | null>(null);
  const [cardElementReady, setCardElementReady] = useState(false);

  const cardContainerRef = useRef<HTMLDivElement>(null);
  const cardElementRef = useRef<CardElementInstance | null>(null);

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

  async function startCheckout() {
    setErrorMessage(null);
    setFinalStatus(null);
    setStatus("creating_intent");

    try {
      const response = await fetch("/api/checkout/create-intent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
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
      setIntentData(data);
      setStatus("ready");
    } catch (error) {
      setErrorMessage("Could not start checkout. Please try again.");
      setStatus("idle");
    }
  }

  // Mount the Card Element directly into our own container div once we
  // have an intent. This never navigates away from /checkout.
  useEffect(() => {
    if (!intentData || !cardContainerRef.current) return;

    let cancelled = false;
    setCardElementReady(false);

    async function mountCardElement() {
      const { init, createElement } = await import(
        "@airwallex/components-sdk"
      );

      // env: 'demo' = sandbox.
      // TODO(production): change to env: 'prod' and load this from
      // NEXT_PUBLIC_AIRWALLEX_ENV so it can vary per deployment without a
      // code change (it's not secret, so NEXT_PUBLIC_ is fine here).
      await init({ env: "demo", enabledElements: ["payments"] });

      if (cancelled) return;

      // The card Element takes no intent at creation time - the intent is
      // supplied later, in element.confirm() below.
      const element = await createElement("card");

      if (cancelled || !element || !cardContainerRef.current) {
        element?.destroy();
        return;
      }

      element.mount(cardContainerRef.current);
      cardElementRef.current = element;
      setCardElementReady(true);
    }

    mountCardElement().catch(() => {
      setErrorMessage("Could not load the card payment form.");
    });

    return () => {
      cancelled = true;
      cardElementRef.current?.destroy();
      cardElementRef.current = null;
      setCardElementReady(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intentData]);

  async function verifyPayment(intentId: string) {
    setStatus("verifying");
    try {
      const response = await fetch("/api/checkout/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ intent_id: intentId }),
      });
      const data = (await response.json()) as { status?: string };

      // We only ever trust this server-verified status, never the raw
      // client-side confirm() result, for deciding success vs. failure.
      setFinalStatus(data.status ?? "UNKNOWN");
      setStatus(data.status === "SUCCEEDED" ? "succeeded" : "failed");
    } catch {
      setErrorMessage("Could not verify payment status.");
      setStatus("failed");
    }
  }

  async function handlePay() {
    if (!intentData || !cardElementRef.current) return;

    setErrorMessage(null);
    setStatus("confirming");

    try {
      // Confirm through the card Element itself. The module-level
      // confirmPaymentIntent() of the legacy airwallex-payment-elements
      // package does not exist in @airwallex/components-sdk - here the
      // equivalent lives on the Element instance (and on the `payments`
      // object returned by init(), which needs the element passed in).
      //
      // element.confirm() handles any required 3D Secure challenge as an
      // in-page overlay/iframe automatically - it never redirects the
      // browser away from this page.
      await cardElementRef.current.confirm({
        intent_id: intentData.id,
        client_secret: intentData.client_secret,
      });

      // Do not trust the resolved value above as final proof of payment -
      // always re-check with our own server, which calls Airwallex's
      // Retrieve PaymentIntent endpoint.
      await verifyPayment(intentData.id);
    } catch (error) {
      // Never log intentData.client_secret here, in dev or prod.
      console.error("Payment confirmation error:", error);

      // Airwallex rejections are plain objects carrying `code` + `message`
      // (e.g. code 'invalid_argument' with a generic "Invalid input..."
      // message). Surfacing the code matters: the message alone is often too
      // vague to tell a bad card number from a bad confirm payload.
      const airwallexError =
        typeof error === "object" && error !== null
          ? (error as { code?: string; message?: string })
          : {};
      const baseMessage =
        (error instanceof Error ? error.message : airwallexError.message) ??
        "Payment was declined or could not be completed.";

      setErrorMessage(
        airwallexError.code
          ? `${baseMessage} (${airwallexError.code})`
          : baseMessage
      );
      setStatus("failed");
    }
  }

  return (
    <main className={styles.page}>
      <h1 className={styles.title}>Demo Shop</h1>
      <p className={styles.subtitle}>
        Sandbox checkout - card details are entered and confirmed right here,
        no redirect to Airwallex.
      </p>

      <div className={styles.layout}>
        <section className={styles.card}>
          <h2>Your cart</h2>
          {PRODUCT_CATALOG.map((product) => (
            <div key={product.id} className={styles.cartItem}>
              <div>
                <div className={styles.itemName}>{product.name}</div>
                <div className={styles.itemMeta}>
                  {product.price.toFixed(2)} {CURRENCY}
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
          <div className={styles.totalRow}>
            <span>Total</span>
            <span>
              {displayTotal.toFixed(2)} {CURRENCY}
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

          {status !== "idle" && (
            <>
              {/* Single mount point for the Airwallex Card Element. */}
              <div
                id="airwallex-card-element"
                ref={cardContainerRef}
                className={styles.cardElementContainer}
              />

              <button
                type="button"
                className={styles.payButton}
                onClick={handlePay}
                disabled={
                  !intentData ||
                  !cardElementReady ||
                  status === "confirming" ||
                  status === "verifying" ||
                  status === "succeeded"
                }
              >
                {status === "confirming" || status === "verifying"
                  ? "Processing..."
                  : !cardElementReady
                    ? "Loading payment form..."
                    : `Pay ${displayTotal.toFixed(2)} ${CURRENCY}`}
              </button>
            </>
          )}

          {errorMessage && (
            <div className={`${styles.banner} ${styles.bannerError}`}>
              {errorMessage}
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

          <p className={styles.helperText}>
            Use an Airwallex sandbox test card - see README.md for the full
            list and how to test success / decline / 3D Secure.
          </p>
        </section>
      </div>
    </main>
  );
}
