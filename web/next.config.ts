import path from "node:path";
import type { NextConfig } from "next";

// Sent with every page and API response. There is no full Content-Security-Policy yet
// (Next's inline scripts would need nonces); frame-ancestors still stops clickjacking.
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  // A private app: keep every page out of search engines.
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
];

// The repo root is the bundler root so the app can import ../design/tokens.css.
// On Vercel, keep "Include files outside the root directory" on (the default).
const nextConfig: NextConfig = {
  turbopack: { root: path.join(__dirname, "..") },
  poweredByHeader: false,
  // Development only: lets another machine on the local network (for example a
  // laptop testing the app) load the dev server's scripts and hot reload.
  allowedDevOrigins: ["192.168.0.5"],
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
