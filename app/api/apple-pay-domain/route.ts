/**
 * Serves Apple's domain-association file at the path Apple checks:
 *   /.well-known/apple-developer-merchantid-domain-association
 * (rewritten here in next.config.mjs - the App Router ignores directories
 * whose name starts with a dot.)
 *
 * From an env var rather than a committed file: each registered domain gets
 * its own file, so switching demo -> production stays a config change.
 */
// Read at request time, not build time - otherwise Next bakes in whatever was
// set during `next build` and switching domains needs a rebuild.
export const dynamic = "force-dynamic";

export function GET() {
  const body = process.env.APPLE_PAY_DOMAIN_ASSOCIATION;

  if (!body) {
    return new Response(
      "APPLE_PAY_DOMAIN_ASSOCIATION is not set. See README.md > Apple Pay.",
      { status: 404, headers: { "Content-Type": "text/plain" } }
    );
  }

  return new Response(body, {
    headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" },
  });
}
