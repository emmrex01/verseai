/**
 * Content Security Policy for Verse.
 *
 * Two CSP strategies based on rendering mode:
 *
 * 1. **Dynamic pages** (/app/*, /auth/*): Nonce-based CSP. Next.js 16
 *    reads the nonce from the `x-nonce` request header and automatically
 *    injects `nonce="..."` attributes on framework scripts and styles
 *    during server-side rendering. This is strictly stronger than
 *    'unsafe-inline'.
 *
 * 2. **Static pages** (/, /login, /signup, /pricing, etc.): Static CSP
 *    with `'unsafe-inline'`. These pages are pre-built at `next build`
 *    time — their HTML is frozen, so per-request nonces CANNOT be
 *    injected into `<script>` tags. Using a nonce in the CSP header
 *    without matching nonce attributes in the HTML would block all
 *    scripts if the policy were enforced.
 *
 * Both strategies are emitted ONLY from proxy.ts to avoid CSP header
 * duplication. When browsers receive multiple CSP headers, they enforce
 * the intersection (most restrictive combination), which can break pages.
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

/** Shared restrictive directives used by both CSP strategies. */
const sharedDirectives = [
  "default-src 'self'",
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

/** Report-only header name during initial rollout. */
const CSP_HEADER_NAME = "Content-Security-Policy-Report-Only";

/**
 * Build a nonce-based CSP header for dynamically rendered pages.
 *
 * Next.js 16 reads the nonce from the `x-nonce` request header and
 * injects `nonce="..."` attributes on its own `<script>` and `<style>`
 * tags during server-side rendering. This means:
 * - The nonce in the CSP header matches the nonce in the HTML.
 * - `'strict-dynamic'` allows nonce-authorised scripts to load children
 *   (required for Next.js code-splitting / dynamic imports).
 * - `'unsafe-inline'` is ignored by modern browsers when a nonce is
 *   present, but kept as a fallback for legacy browsers.
 *
 * Uses Content-Security-Policy-Report-Only during initial rollout. Switch
 * to Content-Security-Policy once confirmed safe. See SECURITY_HEADERS.md.
 *
 * @param nonce - Base64-encoded nonce for this request
 */
export function buildNonceCspHeader(nonce: string): {
  headerName: string;
  headerValue: string;
} {
  const directives = [
    ...sharedDirectives,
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
  ];

  return {
    headerName: CSP_HEADER_NAME,
    headerValue: directives.join("; "),
  };
}

/**
 * Build a static CSP header for statically generated pages.
 *
 * Static pages are pre-built at `next build` time. Their HTML does NOT
 * contain nonce attributes on `<script>` tags — the nonce is a runtime
 * concept that requires server-side rendering to inject. Therefore:
 * - `'unsafe-inline'` is required for scripts to load.
 * - `'strict-dynamic'` is NOT included (it requires a nonce or hash to
 *   be useful — without one, it blocks all scripts).
 * - No nonce is included in the policy.
 *
 * This is weaker than the nonce-based policy but correct for static
 * pages. The alternative — forcing all pages into dynamic rendering —
 * would sacrifice static generation's performance benefits (CDN caching,
 * faster TTFB) for a marginal security gain on marketing pages that
 * contain no user data or sensitive operations.
 *
 * Uses Content-Security-Policy-Report-Only during initial rollout.
 */
export function buildStaticCspHeader(): {
  headerName: string;
  headerValue: string;
} {
  const directives = [
    ...sharedDirectives,
    // 'unsafe-inline' is the only viable option for static pages.
    // 'unsafe-eval' needed in dev only for React error overlay.
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
  ];

  return {
    headerName: CSP_HEADER_NAME,
    headerValue: directives.join("; "),
  };
}

/**
 * Determine whether a pathname corresponds to a dynamically rendered
 * page that supports nonce-based CSP.
 *
 * Dynamic routes (server-rendered on each request):
 * - /app/* — authenticated application pages
 * - /auth/* — authentication callbacks (callback, signout)
 *
 * Everything else is statically generated at build time:
 * - / (homepage), /login, /signup, /pricing, /privacy, /terms, /tools/*
 *
 * @see Build output: ○ = Static, ƒ = Dynamic
 */
export function isDynamicRoute(pathname: string): boolean {
  return pathname.startsWith("/app") || pathname.startsWith("/auth");
}

// Backwards compatibility alias — existing tests reference buildCspHeader.
export const buildCspHeader = buildNonceCspHeader;
