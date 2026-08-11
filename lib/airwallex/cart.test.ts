// Run with: npm test
//
// cart.ts's only import is `import type`, which Node's type stripper erases,
// so this runs on the stdlib test runner with no framework and no deps.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  calculateOrderTotal,
  DEFAULT_CURRENCY,
  PRODUCT_CATALOG,
} from "./cart.ts";

test("charges the catalog price, not whatever the client sent", () => {
  const product = PRODUCT_CATALOG[0];
  const { amount } = calculateOrderTotal([
    { productId: product.id, quantity: 3 },
  ]);

  assert.equal(amount, Math.round(product.price * 3 * 100) / 100);
});

test("never sends Airwallex a float-drifted amount", () => {
  for (const product of PRODUCT_CATALOG) {
    for (let quantity = 1; quantity <= 20; quantity++) {
      const { amount } = calculateOrderTotal([
        { productId: product.id, quantity },
      ]);
      assert.equal(
        amount,
        Number(amount.toFixed(2)),
        `${quantity} x ${product.id} produced ${amount}`
      );
    }
  }
});

test("returns the currency it was given", () => {
  assert.equal(
    calculateOrderTotal([{ productId: "sku-001", quantity: 1 }], "HKD").currency,
    "HKD"
  );
  assert.equal(
    calculateOrderTotal([{ productId: "sku-001", quantity: 1 }]).currency,
    DEFAULT_CURRENCY
  );
});

test("rejects a currency that is not on the allow-list", () => {
  for (const bad of ["GBP", "usd", "", "HKD; DROP TABLE"]) {
    assert.throws(
      () => calculateOrderTotal([{ productId: "sku-001", quantity: 1 }], bad),
      /Unsupported currency/,
      `should have rejected ${JSON.stringify(bad)}`
    );
  }
});

test("rejects unknown products, bad quantities and an empty cart", () => {
  assert.throws(
    () => calculateOrderTotal([{ productId: "sku-999", quantity: 1 }]),
    /Unknown product/
  );
  for (const quantity of [0, 21, 1.5]) {
    assert.throws(
      () => calculateOrderTotal([{ productId: "sku-001", quantity }]),
      /Invalid quantity/,
      `should have rejected quantity ${quantity}`
    );
  }
  assert.throws(() => calculateOrderTotal([]), /Cart is empty/);
});
