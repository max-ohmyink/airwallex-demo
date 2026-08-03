import { getAccessToken } from "./auth";
import { AIRWALLEX_API_BASE } from "./config";

interface AirwallexFetchOptions {
  method?: "GET" | "POST";
  body?: unknown;
}

/**
 * Thin server-side wrapper around the Airwallex REST API. Always injects a
 * fresh bearer token; never called from client code.
 */
export async function airwallexFetch<T>(
  path: string,
  options: AirwallexFetchOptions = {}
): Promise<T> {
  const token = await getAccessToken();

  const response = await fetch(`${AIRWALLEX_API_BASE}${path}`, {
    method: options.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  if (!response.ok) {
    const errorBody = await response.text();
    // Safe to log server-side: this never includes our own secrets, and
    // running only on the server means it never reaches the browser console.
    console.error(`Airwallex API error [${response.status}] ${path}:`, errorBody);
    throw new Error(`Airwallex API request failed: ${response.status}`);
  }

  return response.json() as Promise<T>;
}
