import { NextRequest, NextResponse } from "next/server";
import { airwallexFetch } from "@/lib/airwallex/client";
import type { PaymentIntentResponse } from "@/lib/airwallex/types";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as { intent_id?: string };
    const intentId = body.intent_id;

    if (!intentId) {
      return NextResponse.json({ error: "Missing intent_id" }, { status: 400 });
    }

    // Server-to-server retrieve: this is the authoritative status. The
    // result of client-side confirm() is never trusted directly - we only
    // ever tell the customer "success" after this call confirms it.
    const intent = await airwallexFetch<PaymentIntentResponse>(
      `/api/v1/pa/payment_intents/${intentId}`
    );

    return NextResponse.json({
      status: intent.status,
      amount: intent.amount,
      currency: intent.currency,
    });
  } catch (error) {
    console.error("verify failed:", error);
    return NextResponse.json(
      { error: "Unable to verify payment" },
      { status: 500 }
    );
  }
}
