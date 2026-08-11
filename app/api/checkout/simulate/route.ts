import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { airwallexFetch } from "@/lib/airwallex/client";
import { IS_LIVE } from "@/lib/airwallex/config";
import type { PaymentIntentResponse } from "@/lib/airwallex/types";

/**
 * SANDBOX ONLY. Confirms the intent with a local payment method in its
 * *redirect* flow and hands back the URL Airwallex redirects to - in sandbox
 * that is the provider's own wallet simulator, where you tap "Pay" as a fake
 * shopper. Lets Alipay / WeChat Pay be tested on a laptop, with no account and
 * from outside CN/HK.
 *
 * Not Airwallex's Simulate Shopper Action API: that only drives methods whose
 * sandbox redirect is Airwallex-hosted. Alipay goes to Alipay's own simulator,
 * so it answers 200 and the intent never leaves REQUIRES_CUSTOMER_ACTION.
 *
 * Delete before deploying for real - see "Going live" in README.md.
 */
// mobile_web is the redirect flow, the one that lands on a clickable simulator.
// FPS has no redirect flow at all, so it gets qrcode and returns a QR payload.
const FLOW_BY_METHOD = {
  alipaycn: "mobile_web",
  alipayhk: "mobile_web",
  wechatpay: "mobile_web",
  fps: "qrcode",
} as const;

type LocalMethod = keyof typeof FLOW_BY_METHOD;

export async function POST(request: NextRequest) {
  if (IS_LIVE) {
    return NextResponse.json(
      { error: "Simulation is sandbox-only" },
      { status: 403 }
    );
  }

  try {
    const body = (await request.json()) as {
      intent_id?: string;
      method?: string;
    };

    if (!body.intent_id || !body.method || !(body.method in FLOW_BY_METHOD)) {
      return NextResponse.json(
        {
          error: `Need intent_id and method (${Object.keys(FLOW_BY_METHOD).join(" | ")})`,
        },
        { status: 400 }
      );
    }
    const method = body.method as LocalMethod;

    // Taken from the request so it works on localhost and behind a tunnel
    // without configuration.
    const returnUrl = new URL("/", request.url).toString();

    const confirmed = await airwallexFetch<PaymentIntentResponse>(
      `/api/v1/pa/payment_intents/${body.intent_id}/confirm`,
      {
        method: "POST",
        body: {
          request_id: randomUUID(),
          return_url: returnUrl,
          payment_method: {
            type: method,
            [method]: { flow: FLOW_BY_METHOD[method], os_type: "ios" },
          },
        },
      }
    );

    const url = confirmed.next_action?.url;
    if (!url) {
      return NextResponse.json(
        {
          error: `No redirect URL came back for ${method} (status ${confirmed.status}).`,
          next_action: confirmed.next_action ?? null,
        },
        { status: 502 }
      );
    }

    return NextResponse.json({
      method,
      url,
      status: confirmed.status,
      // QR payloads are deep links (weixin://, alipayconnect://) - tell the
      // client to show them, not navigate to them.
      navigable: url.startsWith("http"),
    });
  } catch (error) {
    console.error("simulate failed:", error);
    // Airwallex's own message is the useful part: "The payment method is not
    // enabled" and "payment_intent has already been confirmed" are the two
    // you'll hit.
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Simulation failed" },
      { status: 500 }
    );
  }
}
