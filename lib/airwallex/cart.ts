import type { CartItemInput } from "./types";

// Demo catalog. In a real store this would come from a database.
// Prices are decimal amounts in the given currency (Airwallex expects a
// decimal amount, e.g. 12.50, not an integer cent count).
export const PRODUCT_CATALOG = [
  { id: "sku-001", name: "Wireless Mouse", price: 19.99 },
  { id: "sku-002", name: "Mechanical Keyboard", price: 59.99 },
  { id: "sku-003", name: "USB-C Hub", price: 24.99 },
] as const;

export const CURRENCY = "USD";

export interface LineItem {
  productId: string;
  name: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
}

export interface OrderTotal {
  amount: number;
  currency: string;
  lineItems: LineItem[];
}

/**
 * Recomputes the order total from the server-side catalog. The client only
 * sends product IDs + quantities - any price/amount it sends is ignored, so
 * a tampered client request can never change what gets charged.
 */
export function calculateOrderTotal(items: CartItemInput[]): OrderTotal {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("Cart is empty");
  }

  const lineItems: LineItem[] = items.map(({ productId, quantity }) => {
    const product = PRODUCT_CATALOG.find((p) => p.id === productId);
    if (!product) {
      throw new Error(`Unknown product: ${productId}`);
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
      throw new Error(`Invalid quantity for ${productId}`);
    }
    const lineTotal = Math.round(product.price * quantity * 100) / 100;
    return {
      productId: product.id,
      name: product.name,
      unitPrice: product.price,
      quantity,
      lineTotal,
    };
  });

  const amount =
    Math.round(lineItems.reduce((sum, item) => sum + item.lineTotal, 0) * 100) / 100;

  return { amount, currency: CURRENCY, lineItems };
}
