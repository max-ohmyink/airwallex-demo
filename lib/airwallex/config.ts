// The one environment switch. Server and browser both read this module, so
// going live is a config change, not a code change.
//
// NEXT_PUBLIC_ is correct: "demo vs prod" is not a secret, and the browser
// SDK's init({ env }) needs it. The credentials live in auth.ts and never
// leave the server, which is what makes this file safe to import from a
// "use client" component.
const rawEnv = (process.env.NEXT_PUBLIC_AIRWALLEX_ENV ?? "demo").toLowerCase();

// Throw rather than silently sending production traffic to the sandbox.
if (rawEnv !== "demo" && rawEnv !== "prod") {
  throw new Error(
    `NEXT_PUBLIC_AIRWALLEX_ENV must be "demo" or "prod", got "${rawEnv}"`
  );
}

/** Passed straight to the browser SDK's init({ env }). */
export const AIRWALLEX_ENV: "demo" | "prod" = rawEnv;

/** True when pointing at real money. Guards the sandbox-only simulate route. */
export const IS_LIVE = AIRWALLEX_ENV === "prod";

export const AIRWALLEX_API_BASE = IS_LIVE
  ? "https://api.airwallex.com"
  : "https://api-demo.airwallex.com";
