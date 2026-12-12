import type { NextRequest } from "next/server";

/**
 * CSRF protection for cookie-authenticated state-changing requests.
 *
 * Strategy: Origin/Referer validation + custom header requirement.
 *
 * Layer 1 — Origin/Referer:
 *   Every state-changing request (POST, PUT, PATCH, DELETE) must include an
 *   Origin or Referer header matching the allowed site origin. Modern browsers
 *   always send Origin on cross-origin requests, so a missing header means the
 *   request is same-origin (safe) or from a non-browser client (which wouldn't
 *   carry cookies). However, some privacy extensions or proxies strip these
 *   headers, so we reject missing headers on state-changing requests as an
 *   explicit security choice — legitimate browser requests always include them.
 *
 * Layer 2 — Custom header:
 *   State-changing requests must include an `X-Requested-With` header. HTML
 *   forms cannot set custom headers, so a plain <form> CSRF attack is blocked
 *   even if origin validation somehow fails. Cross-origin requests with custom
 *   headers trigger a CORS preflight, which is separately controlled.
 *
 * Exempt routes:
 *   - /api/stripe/webhook — uses Stripe signature verification
 *   - /api/free-check — no cookie authentication
 *   - GET/HEAD/OPTIONS — read-only or preflight
 *
 * This module is intentionally separate from CORS. CORS controls whether the
 * browser reveals response data to cross-origin scripts. CSRF controls whether
 * the server accepts a state-changing request that might have been forged.
 */

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** Routes that use their own authentication and don't rely on cookies. */
const EXEMPT_PATHS = ["/api/stripe/webhook", "/api/free-check"];

/** HTTP methods that do not change state. */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getAllowedOrigin(): string {
  if (process.env.NEXT_PUBLIC_SITE_URL) {
    return process.env.NEXT_PUBLIC_SITE_URL.replace(/\/$/, "");
  }
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  return "http://localhost:3000";
}

/** Extract the origin from a Referer URL, returning null on failure. */
function originFromReferer(referer: string): string | null {
  try {
    const url = new URL(referer);
    return `${url.protocol}//${url.host}`;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export type CsrfResult =
  | { ok: true }
  | { ok: false; reason: string };

/**
 * Validate a request against CSRF rules.
 *
 * Returns `{ ok: true }` if the request is allowed, or `{ ok: false, reason }`
 * if it should be rejected with 403.
 *
 * Call this in the proxy for all `/api/` routes before proceeding.
 */
export function validateCsrf(request: NextRequest): CsrfResult {
  // Safe methods don't change state.
  if (SAFE_METHODS.has(request.method)) {
    return { ok: true };
  }

  // Exempt routes use their own verification.
  const path = request.nextUrl.pathname;
  if (EXEMPT_PATHS.some((p) => path === p || path.startsWith(p + "/"))) {
    return { ok: true };
  }

  // --- Layer 1: Origin / Referer validation ---

  const origin = request.headers.get("origin");
  const referer = request.headers.get("referer");
  const allowed = getAllowedOrigin();

  // Determine the request's claimed origin.
  const claimedOrigin = origin ?? (referer ? originFromReferer(referer) : null);

  if (!claimedOrigin) {
    // No Origin and no Referer. This could be:
    // - A privacy extension stripping headers (rare in practice on same-origin)
    // - A non-browser client (curl, Postman) — these don't carry cookies
    // - An attack trying to bypass origin checks
    //
    // We reject to be safe. Legitimate browser requests to same-origin APIs
    // include at least a Referer in modern browsers. Non-browser clients
    // that need to call these APIs should use token auth, not cookies.
    return { ok: false, reason: "Missing Origin and Referer headers" };
  }

  if (claimedOrigin !== allowed) {
    return { ok: false, reason: "Origin mismatch" };
  }

  // --- Layer 2: Custom header requirement ---
  //
  // The X-Requested-With header cannot be set by HTML forms. This blocks
  // form-based CSRF attacks even if an attacker somehow spoofs the Origin.
  // Any non-empty value is accepted; the convention is "XMLHttpRequest".

  const xRequestedWith = request.headers.get("x-requested-with");
  if (!xRequestedWith) {
    return { ok: false, reason: "Missing X-Requested-With header" };
  }

  return { ok: true };
}
