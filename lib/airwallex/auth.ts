import { AIRWALLEX_API_BASE, AIRWALLEX_ENV } from "./config";
import type { LoginResponse } from "./types";

// ponytail: in-memory, so each server instance logs in separately. A
// multi-instance deployment wants a shared cache (Redis).
let cachedToken: { token: string; expiresAtMs: number } | null = null;

const EXPIRY_SAFETY_MARGIN_MS = 60_000;

/**
 * Returns a valid access token, logging in again only when the cached one is
 * missing or about to expire. Server-only: AIRWALLEX_CLIENT_ID / _API_KEY must
 * never carry a NEXT_PUBLIC_ prefix.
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
    headers: { "x-client-id": clientId, "x-api-key": apiKey },
  });

  if (!response.ok) {
    console.error("Airwallex login failed:", response.status, await response.text());

    // Name the env and host: a 401 here is nearly always a key pair from the
    // other environment, and the bare message sends you hunting the dashboard.
    throw new Error(
      `Failed to authenticate with Airwallex (env=${AIRWALLEX_ENV}, ` +
        `${AIRWALLEX_API_BASE}). A 401 here usually means the Client ID / API ` +
        `Key pair belongs to the other environment.`
    );
  }

  const data = (await response.json()) as LoginResponse;
  cachedToken = {
    token: data.token,
    expiresAtMs: new Date(data.expires_at).getTime() - EXPIRY_SAFETY_MARGIN_MS,
  };

  return cachedToken.token;
}
