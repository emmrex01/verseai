import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { validateCsrf } from "@/lib/api/csrf";

// ---------------------------------------------------------------------------
// CORS helpers (inline to avoid import issues in the proxy module)
// ---------------------------------------------------------------------------

function getAllowedOrigin(): string {
  if (process.env.NEXT_PUBLIC_SITE_URL) return process.env.NEXT_PUBLIC_SITE_URL.replace(/\/$/, "");
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  return "http://localhost:3000";
}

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
  matcher: ["/app/:path*", "/login", "/signup", "/api/((?!stripe/webhook|free-check).*)"],
};
