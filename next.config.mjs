/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,

  async rewrites() {
    return [
      // Apple checks this exact path when you register a domain for Apple Pay.
      // The App Router can't own a route segment starting with ".", so serve it
      // from a normal route handler.
      {
        source: "/.well-known/apple-developer-merchantid-domain-association",
        destination: "/api/apple-pay-domain",
      },
    ];
  },
};

export default nextConfig;
