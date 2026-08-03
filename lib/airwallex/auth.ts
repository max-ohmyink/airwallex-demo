import { AIRWALLEX_API_BASE } from "./config";
import type { LoginResponse } from "./types";

// Module-level in-memory cache. Fine for a single-instance demo; a
// multi-instance production deployment needs a shared cache (e.g. Redis)
// so every instance doesn't hit the login endpoint independently.
let cachedToken: { token: string; expiresAtMs: number } | null = null;

const EXPIRY_SAFETY_MARGIN_MS = 60_000;

/**
 * Returns a valid Airwallex access token, logging in again only when the
 * cached one is missing or about to expire. Server-only - reads
 * AIRWALLEX_CLIENT_ID / AIRWALLEX_API_KEY, which must never be exposed to
 * the client (no NEXT_PUBLIC_ prefix).
 */
export async function getAccessToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAtMs > Date.now()) {
    return cachedToken.token;
  }

  const clientId = process.env.AIRWALLEX_CLIENT_ID;
  const apiKey = process.env.AIRWALLEX_API_KEY;

  if (!clientId || !apiKey) {
    throw new Error(
      "Missing AIRWALLEX_CLIENT_ID / AIRWALLEX_API_KEY environment variables"
    );
  }

  const response = await fetch(`${AIRWALLEX_API_BASE}/api/v1/authentication/login`, {
    method: "POST",
    headers: {
      "x-client-id": clientId,
      "x-api-key": apiKey,
    },
  });

  if (!response.ok) {
    const errorBody = await response.text();
    console.error("Airwallex login failed:", response.status, errorBody);
    throw new Error("Failed to authenticate with Airwallex");
  }

  const data = (await response.json()) as LoginResponse;
  cachedToken = {
    token: data.token,
    expiresAtMs: new Date(data.expires_at).getTime() - EXPIRY_SAFETY_MARGIN_MS,
  };

  return cachedToken.token;
}
