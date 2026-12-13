import type { NextConfig } from "next";

// ---------------------------------------------------------------------------
// Security response headers
// ---------------------------------------------------------------------------
// Non-CSP security headers applied to every response via Next.js config.
//
// CSP is handled EXCLUSIVELY in proxy.ts to avoid header duplication.
// When browsers receive multiple CSP headers they enforce the intersection
// (most restrictive), which could block resources if policies conflict.
// By emitting CSP only from the proxy, each route gets exactly one policy:
//
// - Dynamic pages (/app/*, /auth/*): nonce-based CSP — Next.js injects
//   nonce attributes on script/style tags during server-side rendering.
// - Static pages (/, /login, /pricing, etc.): static CSP with
//   'unsafe-inline' — static HTML is pre-built at build time, so per-
//   request nonces cannot be injected into the HTML.
// - API routes: no CSP (they return JSON, not HTML).
//
// See SECURITY_HEADERS.md for the full CSP strategy.
// ---------------------------------------------------------------------------

const isDev = process.env.NODE_ENV === "development";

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

  // Enforce HTTPS. max-age=2 years. preload is NOT set — that requires a
  // separate submission to the HSTS preload list and should only be done
  // when the domain is confirmed to be HTTPS-only. Skipped in dev to
  // avoid localhost issues.
  //
  // includeSubDomains is intentionally omitted: the production domain
  // strategy has not been confirmed, and including it could break
  // subdomains that do not yet support HTTPS. It should be added once
  // all subdomains are verified to use HTTPS exclusively.
  ...(isDev
    ? []
    : [
        {
          key: "Strict-Transport-Security",
          value: "max-age=63072000",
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
