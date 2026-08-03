import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { airwallexFetch } from "@/lib/airwallex/client";
import { calculateOrderTotal } from "@/lib/airwallex/cart";
import type { CartItemInput, PaymentIntentResponse } from "@/lib/airwallex/types";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as { items?: CartItemInput[] };
    const items = body.items ?? [];

    // Amount is always derived from our own catalog, never from client input.
    const { amount, currency } = calculateOrderTotal(items);

    const merchantOrderId = `order_${randomUUID()}`;

    const intent = await airwallexFetch<PaymentIntentResponse>(
      "/api/v1/pa/payment_intents/create",
      {
        method: "POST",
        body: {
          request_id: randomUUID(),
          amount,
          currency,
          merchant_order_id: merchantOrderId,
        },
      }
    );

    // Only return what the Card Element needs - nothing else from the
    // Airwallex response is forwarded to the client.
    return NextResponse.json({
      id: intent.id,
      client_secret: intent.client_secret,
    });
  } catch (error) {
    console.error("create-intent failed:", error);
    return NextResponse.json(
      { error: "Unable to create payment intent" },
      { status: 500 }
    );
  }
}
