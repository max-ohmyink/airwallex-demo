// TODO(production): when AIRWALLEX_ENV=prod, this resolves to the live API.
// Make sure AIRWALLEX_CLIENT_ID / AIRWALLEX_API_KEY are also swapped to
// production credentials at that point (see .env.local.example).
export const AIRWALLEX_API_BASE =
  process.env.AIRWALLEX_ENV === "prod"
    ? "https://api.airwallex.com"
    : "https://api-demo.airwallex.com";
