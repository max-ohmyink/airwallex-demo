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
    // Server-side only, and never contains our own secrets.
    console.error(`Airwallex API error [${response.status}] ${path}:`, errorBody);

    // Airwallex's own `message` is usually the whole answer - "The payment
    // method is not enabled" tells you where to go, a bare 400 does not.
    let detail = "";
    try {
      const parsed = JSON.parse(errorBody) as { code?: string; message?: string };
      if (parsed.message) {
        detail = ` - ${parsed.message}${parsed.code ? ` (${parsed.code})` : ""}`;
      }
    } catch {
      // Non-JSON body; the status alone will have to do.
    }

    throw new Error(`Airwallex API request failed: ${response.status}${detail}`);
  }

  // Some endpoints answer 200 with an empty body, and response.json() throws
  // on empty input.
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}
