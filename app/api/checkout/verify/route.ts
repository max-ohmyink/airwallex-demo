import { NextRequest, NextResponse } from "next/server";
import { airwallexFetch } from "@/lib/airwallex/client";
import type { PaymentIntentResponse } from "@/lib/airwallex/types";

/**
 * Server-to-server retrieve: the authoritative status. The client's own
 * confirm() result is never trusted - we only say "success" after this.
 */
export async function POST(request: NextRequest) {
  try {
    const { intent_id: intentId } = (await request.json()) as {
      intent_id?: string;
    };

    if (!intentId) {
      return NextResponse.json({ error: "Missing intent_id" }, { status: 400 });
    }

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
