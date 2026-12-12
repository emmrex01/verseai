import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { validateCsrf } from "@/lib/api/csrf";
import { getClientIp, hashIp, hashUserId } from "@/lib/api/ip";
import { getAllowedOrigin } from "@/lib/api/origin";
import { checkRateLimit } from "@/lib/api/rate-limit";

// ---------------------------------------------------------------------------
// CORS helpers
// ---------------------------------------------------------------------------

function applyCorsHeaders(request: NextRequest, response: NextResponse): NextResponse | null {
  const origin = request.headers.get("origin");
  const allowed = getAllowedOrigin();

  // Cross-origin request with a disallowed origin → reject.
  if (origin && origin !== allowed) {
    return new NextResponse(JSON.stringify({ error: "Origin not allowed" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
  }

  // Set CORS headers on every API response.
  response.headers.set("Access-Control-Allow-Origin", allowed);
  response.headers.set("Access-Control-Allow-Credentials", "true");
  response.headers.set("Vary", "Origin");

  // Preflight requests get the full set.
  if (request.method === "OPTIONS") {
    response.headers.set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    response.headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With");
    response.headers.set("Access-Control-Max-Age", "86400");
  }

  return null; // null = no rejection, proceed normally.
}

// ---------------------------------------------------------------------------
// Proxy
// ---------------------------------------------------------------------------

/** Refresh the Supabase session cookie, enforce CORS on API routes, and keep
 *  signed-out visitors out of /app. */
export async function proxy(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return NextResponse.next();

  let response = NextResponse.next({ request });
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (toSet, headers) => {
        toSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        toSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        Object.entries(headers ?? {}).forEach(([k, v]) => response.headers.set(k, v));
      },
    },
  });

  const { data } = await supabase.auth.getUser();

  // Enforce CORS and CSRF on API routes (not on page routes).
  if (request.nextUrl.pathname.startsWith("/api/")) {
    // CORS: reject cross-origin requests from disallowed origins.
    const rejection = applyCorsHeaders(request, response);
    if (rejection) return rejection;

    // CSRF: reject state-changing requests without valid origin + custom header.
    // This is a separate control from CORS — see src/lib/api/csrf.ts.
    const csrf = validateCsrf(request);
    if (!csrf.ok) {
      return new NextResponse(JSON.stringify({ error: csrf.reason }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    }

    // Rate limiting: control request frequency per user (authenticated) or
    // per IP (unauthenticated). This is separate from job concurrency and
    // AI cost controls, which live in the route handlers.
    const identifier = data.user
      ? `user:${hashUserId(data.user.id)}`
      : `ip:${hashIp(getClientIp(request.headers))}`;

    const rateResult = await checkRateLimit(
      request.nextUrl.pathname,
      identifier,
      request.method,
    );

    if (rateResult.bucket) {
      response.headers.set("X-RateLimit-Limit", String(rateResult.limit));
      response.headers.set("X-RateLimit-Remaining", String(Math.max(0, rateResult.limit - rateResult.count)));
      response.headers.set("X-RateLimit-Reset", String(rateResult.resetAtSeconds));
    }

    if (!rateResult.allowed) {
      const status = rateResult.storeError ? 503 : 429;
      const message = rateResult.storeError
        ? "Rate limiting is temporarily unavailable. Please try again shortly."
        : `Too many requests. Please wait ${rateResult.retryAfterSeconds} seconds.`;

      return new NextResponse(JSON.stringify({ error: message, retryAfter: rateResult.retryAfterSeconds }), {
        status,
        headers: {
          "Content-Type": "application/json",
          "Retry-After": String(rateResult.retryAfterSeconds),
          "X-RateLimit-Limit": String(rateResult.limit),
          "X-RateLimit-Remaining": "0",
          "X-RateLimit-Reset": String(rateResult.resetAtSeconds),
        },
      });
    }
  }

  if (!data.user && request.nextUrl.pathname.startsWith("/app")) {
    const login = request.nextUrl.clone();
    login.pathname = "/login";
    login.searchParams.set("next", request.nextUrl.pathname);
    return NextResponse.redirect(login);
  }
  return response;
}

export const config = {
  matcher: [
    "/app/:path*",
    "/login",
    "/signup",
    // Exclude only the exact exempt routes (and their sub-paths) from the proxy.
    // The negative lookahead requires end-of-string or "/" after the exempt name
    // so that e.g. /api/free-check-admin is NOT accidentally excluded.
    "/api/((?!stripe/webhook(?:$|/)|free-check(?:$|/)).*)",
  ],
};
