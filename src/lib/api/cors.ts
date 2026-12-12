import { NextResponse, type NextRequest } from "next/server";

/**
 * CORS and CSRF protection for API routes.
 *
 * CORS: Only the production origin (from NEXT_PUBLIC_SITE_URL or VERCEL_PROJECT_PRODUCTION_URL)
 * is allowed. All other origins are rejected for credentialed requests.
 *
 * CSRF: Cookie-authenticated requests (anything that isn't the Stripe webhook or free-check)
 * must have an Origin header matching the allowed origin. This prevents cross-site request
 * forgery because browsers always send Origin on cross-origin requests, and attackers cannot
 * spoof it.
 *
 * Usage: Call `corsHeaders(request)` at the top of any API route handler.
 * For preflight: export { OPTIONS } from "@/lib/api/cors";
 */

function getAllowedOrigin(): string {
  // Explicit site URL takes priority (set in production).
  if (process.env.NEXT_PUBLIC_SITE_URL) {
    return process.env.NEXT_PUBLIC_SITE_URL.replace(/\/$/, "");
  }
  // Vercel sets this automatically on the production deployment.
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  // Local development fallback.
  return "http://localhost:3000";
}

/**
 * Validate origin and return CORS headers. Returns null if the origin is not allowed
 * (the route should return 403).
 */
export function corsHeaders(request: NextRequest): Record<string, string> | null {
  const origin = request.headers.get("origin");
  const allowed = getAllowedOrigin();

  // No Origin header = same-origin request (or a non-browser client like cURL).
  // Safe for CSRF because browsers always send Origin on cross-origin requests.
  if (!origin) {
    return {
      "Access-Control-Allow-Origin": allowed,
      "Access-Control-Allow-Credentials": "true",
      Vary: "Origin",
    };
  }

  if (origin !== allowed) {
    return null; // Reject: origin not in allowlist.
  }

  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Requested-With",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

/**
 * Reusable CORS preflight handler.
 * Import and re-export in your route: export { OPTIONS } from "@/lib/api/cors";
 */
export async function OPTIONS(request: NextRequest) {
  const headers = corsHeaders(request);
  if (!headers) {
    return new NextResponse(null, { status: 403 });
  }
  return new NextResponse(null, { status: 204, headers });
}

/**
 * Wraps a NextResponse with CORS headers. Use after corsHeaders() validation.
 */
export function withCors(response: NextResponse, headers: Record<string, string>): NextResponse {
  for (const [key, value] of Object.entries(headers)) {
    response.headers.set(key, value);
  }
  return response;
}
