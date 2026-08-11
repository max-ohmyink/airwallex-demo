import type { CartItemInput } from "./types";

// Token prices so a live test costs cents. Raise to realistic numbers when the
// demo needs to look like a real shop. Decimal amounts, not integer cents -
// that is what Airwallex expects.
export const PRODUCT_CATALOG = [
  { id: "sku-001", name: "Wireless Mouse", price: 0.01 },
  { id: "sku-002", name: "Mechanical Keyboard", price: 0.02 },
  { id: "sku-003", name: "USB-C Hub", price: 0.03 },
] as const;

// Currency decides which methods Airwallex offers: FPS is HKD/CNY, Alipay HK is
// HKD, Alipay CN is CNY, WeChat Pay is CNY/HKD. Card and wallets take all three.
export const SUPPORTED_CURRENCIES = ["USD", "HKD", "CNY"] as const;
export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

/** HKD gives the widest payment-method coverage. */
export const DEFAULT_CURRENCY: SupportedCurrency = "HKD";

/** Two-letter country for the Apple Pay / Google Pay request options. */
export const COUNTRY_BY_CURRENCY: Record<SupportedCurrency, string> = {
  USD: "US",
  HKD: "HK",
  CNY: "HK",
};

/**
 * Recomputes the total from the server-side catalog. The client sends only
 * product IDs and quantities, so it can never change what gets charged. The
 * currency does come from the client - it picks the methods on offer - so it
 * is checked against the allow-list here.
 *
 * ponytail: the same number is charged in every currency. Add real FX or a
 * per-currency price list if this ever sells anything.
 */
export function calculateOrderTotal(
  items: CartItemInput[],
  currency: string = DEFAULT_CURRENCY
): { amount: number; currency: SupportedCurrency } {
  if (!(SUPPORTED_CURRENCIES as readonly string[]).includes(currency)) {
    throw new Error(`Unsupported currency: ${currency}`);
  }

  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("Cart is empty");
  }

  const total = items.reduce((sum, { productId, quantity }) => {
    const product = PRODUCT_CATALOG.find((p) => p.id === productId);
    if (!product) {
      throw new Error(`Unknown product: ${productId}`);
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
      throw new Error(`Invalid quantity for ${productId}`);
    }
    // Round per line and again at the end: float multiplication drifts
    // (0.03 * 7 is 0.21000000000000002) and Airwallex rejects the drift.
    return sum + Math.round(product.price * quantity * 100) / 100;
  }, 0);

  return {
    amount: Math.round(total * 100) / 100,
    currency: currency as SupportedCurrency,
  };
}
