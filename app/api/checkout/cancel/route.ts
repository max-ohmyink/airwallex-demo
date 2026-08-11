import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { airwallexFetch } from "@/lib/airwallex/client";

/**
 * Kills an intent the shopper abandoned before pressing pay, so nothing is
 * left sitting in CREATED. Called from `pagehide` via navigator.sendBeacon,
 * which posts text/plain - request.json() ignores Content-Type.
 */
export async function POST(request: NextRequest) {
  const { intent_id: intentId } = (await request.json()) as {
    intent_id?: string;
  };

  if (!intentId) {
    return NextResponse.json({ error: "Missing intent_id" }, { status: 400 });
  }

  try {
    await airwallexFetch(`/api/v1/pa/payment_intents/${intentId}/cancel`, {
      method: "POST",
      body: {
        request_id: randomUUID(),
        cancellation_reason: "Shopper left the checkout page",
      },
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    // Airwallex refuses to cancel a paid intent, which is what we want. 200
    // either way: the caller is a beacon that cannot read the response.
    console.error("cancel failed:", error);
    return NextResponse.json({ ok: false });
  }
}
