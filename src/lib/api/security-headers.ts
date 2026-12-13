/**
 * Nonce-based Content Security Policy for proxy-covered routes.
 *
 * Generates a per-request nonce and builds a CSP header that Next.js 16
 * automatically applies to its own scripts and styles. This is strictly
 * stronger than the static CSP in next.config.ts because:
 *
 * 1. `'nonce-{value}'` replaces `'unsafe-inline'` for scripts.
 * 2. `'strict-dynamic'` allows nonce-authorised scripts to load their own
 *    children, which is how Next.js dynamic imports work.
 * 3. Modern browsers ignore `'unsafe-inline'` when a nonce is present.
 *
 * Resource inventory (2026-12-13):
 * - Scripts: self-hosted Next.js bundles only, no external scripts
 * - Styles: Tailwind-generated CSS, no external stylesheets
 * - Fonts: self-hosted via next/font/local (.woff2), no Google Fonts CDN
 * - Connect: same-origin API + Supabase project URL (*.supabase.co)
 * - Images: self-hosted only
 * - No iframes, no object/embed, no external media
 *
 * @module
 */

const isDev = process.env.NODE_ENV === "development";

/**
 * Generate a cryptographically random nonce for CSP.
 * Uses crypto.randomUUID() which is available in Node.js 19+ and all
 * modern edge runtimes.
 */
export function generateNonce(): string {
  return Buffer.from(crypto.randomUUID()).toString("base64");
}

/**
 * Build a nonce-based CSP header value.
 *
 * Uses Content-Security-Policy-Report-Only during initial rollout to
 * monitor for violations without breaking the application. Switch to
 * Content-Security-Policy once confirmed safe. See SECURITY_HEADERS.md.
 *
 * @param nonce - Base64-encoded nonce for this request
 * @returns Object with header name and value
 */
export function buildCspHeader(nonce: string): {
  headerName: string;
  headerValue: string;
} {
  const directives = [
    "default-src 'self'",

    // 'nonce-{value}': only scripts with this nonce may execute.
    // 'strict-dynamic': scripts loaded by a nonce-authorised script inherit
    //   permission — required for Next.js code-splitting / dynamic imports.
    // 'unsafe-eval': required in dev only for React error overlay.
    // 'unsafe-inline': ignored by browsers that support 'nonce-', kept as
    //   fallback for older browsers (IE 11) where it is the only option.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""} 'unsafe-inline'`,

    // 'nonce-{value}' for styles: Next.js applies this to its generated
    // style tags. 'unsafe-inline' is fallback for browsers without nonce
    // support.
    `style-src 'self' 'nonce-${nonce}' 'unsafe-inline'`,

    "img-src 'self' blob: data:",
    "font-src 'self'",

    // Supabase browser client: REST API over HTTPS and Realtime over WSS.
    // Wildcard *.supabase.co covers any project URL.
    "connect-src 'self' https://*.supabase.co wss://*.supabase.co",

    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",

    // Prevent embedding: 'frame-ancestors' is the CSP equivalent of
    // X-Frame-Options but more flexible and supported by all modern browsers.
    "frame-ancestors 'none'",
    "frame-src 'none'",

    // Only upgrade insecure requests in production — dev uses localhost.
    ...(isDev ? [] : ["upgrade-insecure-requests"]),
  ];

  return {
    // Report-only during initial rollout. Violations are logged in browser
    // DevTools (Console tab) without blocking resources.
    //
    // To enforce: change to "Content-Security-Policy" after monitoring
    // confirms no false positives. See SECURITY_HEADERS.md for the
    // enforcement checklist.
    headerName: "Content-Security-Policy-Report-Only",
    headerValue: directives.join("; "),
  };
}
