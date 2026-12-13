import type { NextConfig } from "next";

// ---------------------------------------------------------------------------
// Security response headers
// ---------------------------------------------------------------------------
// Static headers applied to every response via Next.js config.
//
// CSP is handled separately in proxy.ts with per-request nonces for pages
// the proxy covers. This config provides a static fallback CSP for any
// routes outside the proxy matcher (e.g. marketing pages, static assets).
//
// The static CSP uses 'unsafe-inline' because it cannot inject nonces.
// Modern browsers that support 'strict-dynamic' (all current browsers)
// ignore 'unsafe-inline' when a nonce is present, so the proxy's nonce-
// based CSP is strictly stronger on the routes it covers.
// ---------------------------------------------------------------------------

const isDev = process.env.NODE_ENV === "development";

// Verse resource inventory (2026-12-13):
// - Fonts: self-hosted via next/font/local (.woff2 files) — no external CDN
// - Supabase: browser client connects to *.supabase.co via fetch
// - Stripe: server-side SDK only — no client-side js.stripe.com
// - API calls: same-origin /api/* via apiFetch()
// - Images: self-hosted only — no external image domains
// - Scripts: no external scripts, no analytics, no third-party tags
// - JSON-LD: type="application/ld+json" — not executable, CSP script-src
//   does not apply

const staticCsp = [
  "default-src 'self'",
  // 'unsafe-inline' required for static CSP (no nonce available here).
  // 'unsafe-eval' needed in dev only for React error overlay.
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self'",
  // Supabase browser client: connect to the project's Supabase URL.
  // The wildcard covers any Supabase project URL set in env.
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "frame-src 'none'",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const securityHeaders = [
  // Prevent MIME-sniffing away from declared Content-Type.
  { key: "X-Content-Type-Options", value: "nosniff" },

  // Prevent embedding in iframes (clickjacking protection).
  // frame-ancestors in CSP provides the same protection for modern browsers;
  // X-Frame-Options covers legacy browsers (IE 11, older Edge).
  { key: "X-Frame-Options", value: "DENY" },

  // Control Referer header leakage.
  // 'strict-origin-when-cross-origin' sends origin-only on cross-origin
  // requests (never the full URL path, which could contain book IDs or
  // session tokens in query params).
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },

  // Enforce HTTPS. max-age=2 years; includeSubDomains ensures all
  // subdomains also use HTTPS. preload is NOT set — that requires a
  // separate submission to the HSTS preload list and should only be done
  // when the domain is confirmed to be HTTPS-only. Skipped in dev to
  // avoid localhost issues.
  ...(isDev
    ? []
    : [
        {
          key: "Strict-Transport-Security",
          value: "max-age=63072000; includeSubDomains",
        },
      ]),

  // Restrict browser features that Verse does not use.
  // Each feature is explicitly denied to reduce attack surface.
  {
    key: "Permissions-Policy",
    value: [
      "camera=()",
      "microphone=()",
      "geolocation=()",
      "payment=()",
      "usb=()",
      "magnetometer=()",
      "gyroscope=()",
      "accelerometer=()",
    ].join(", "),
  },

  // Static CSP — applied as report-only to avoid breaking existing
  // functionality during rollout. The proxy adds the enforced nonce-based
  // CSP on the routes it covers. See SECURITY_HEADERS.md for rollout plan.
  //
  // Using Content-Security-Policy-Report-Only allows monitoring violations
  // in browser DevTools without blocking legitimate resources.
  { key: "Content-Security-Policy-Report-Only", value: staticCsp },
];

const nextConfig: NextConfig = {
  // Suppress the X-Powered-By: Next.js header to avoid disclosing
  // the framework and version to potential attackers.
  poweredByHeader: false,

  async headers() {
    return [
      {
        // Apply security headers to all routes.
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
