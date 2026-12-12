import { NextResponse, type NextRequest } from "next/server";
import { getAllowedOrigin } from "./origin";

/**
 * CORS protection for API routes.
 *
 * Only the configured trusted origin is allowed. All other origins are
 * rejected for credentialed requests.
 *
 * Usage: Call `corsHeaders(request)` at the top of any API route handler.
 * For preflight: export { OPTIONS } from "@/lib/api/cors";
 */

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
