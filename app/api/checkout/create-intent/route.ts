import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { airwallexFetch } from "@/lib/airwallex/client";
import { calculateOrderTotal } from "@/lib/airwallex/cart";
import type { CartItemInput, PaymentIntentResponse } from "@/lib/airwallex/types";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      items?: CartItemInput[];
      currency?: string;
    };

    // Amount always comes from our own catalog, never from client input.
    const { amount, currency } = calculateOrderTotal(body.items ?? [], body.currency);

    const intent = await airwallexFetch<PaymentIntentResponse>(
      "/api/v1/pa/payment_intents/create",
      {
        method: "POST",
        body: {
          request_id: randomUUID(),
          amount,
          currency,
          merchant_order_id: `order_${randomUUID()}`,
        },
      }
    );

    // Only what Drop-in needs. `currency` is echoed so the element mounts with
    // the server's value, not the client's own state.
    return NextResponse.json({
      id: intent.id,
      client_secret: intent.client_secret,
      currency,
    });
  } catch (error) {
    console.error("create-intent failed:", error);
    return NextResponse.json(
      { error: "Unable to create payment intent" },
      { status: 500 }
    );
  }
}
