import { describe, it, expect, vi, afterEach } from "vitest";
import { validateCsrf, type CsrfResult } from "@/lib/api/csrf";

// ---------------------------------------------------------------------------
// Helpers: minimal NextRequest mock for CSRF validation
// ---------------------------------------------------------------------------

function makeRequest({
  method = "GET",
  pathname = "/api/books/123/analyze",
  origin,
  referer,
  xRequestedWith,
}: {
  method?: string;
  pathname?: string;
  origin?: string | null;
  referer?: string | null;
  xRequestedWith?: string | null;
}) {
  const headers = new Map<string, string>();
  if (origin !== undefined && origin !== null) headers.set("origin", origin);
  if (referer !== undefined && referer !== null) headers.set("referer", referer);
  if (xRequestedWith !== undefined && xRequestedWith !== null) headers.set("x-requested-with", xRequestedWith);

  return {
    method,
    headers: {
      get: (name: string) => headers.get(name.toLowerCase()) ?? null,
    },
    nextUrl: { pathname },
  } as unknown as import("next/server").NextRequest;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("CSRF validation", () => {
  // -------------------------------------------------------------------------
  // Safe methods — should always pass regardless of headers
  // -------------------------------------------------------------------------

  describe("safe methods (GET, HEAD, OPTIONS)", () => {
    it("allows GET requests without any CSRF headers", () => {
      const result = validateCsrf(makeRequest({ method: "GET" }));
      expect(result.ok).toBe(true);
    });

    it("allows HEAD requests without any CSRF headers", () => {
      const result = validateCsrf(makeRequest({ method: "HEAD" }));
      expect(result.ok).toBe(true);
    });

    it("allows OPTIONS requests without any CSRF headers", () => {
      const result = validateCsrf(makeRequest({ method: "OPTIONS" }));
      expect(result.ok).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Exempt routes — should pass even for state-changing methods
  // -------------------------------------------------------------------------

  describe("exempt routes", () => {
    it("allows POST to /api/stripe/webhook without CSRF headers", () => {
      const result = validateCsrf(
        makeRequest({ method: "POST", pathname: "/api/stripe/webhook" }),
      );
      expect(result.ok).toBe(true);
    });

    it("allows POST to /api/free-check without CSRF headers", () => {
      const result = validateCsrf(
        makeRequest({ method: "POST", pathname: "/api/free-check" }),
      );
      expect(result.ok).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Valid state-changing requests — proper origin + custom header
  // -------------------------------------------------------------------------

  describe("valid state-changing requests", () => {
    it("allows POST with correct origin and X-Requested-With", () => {
      const result = validateCsrf(
        makeRequest({
          method: "POST",
          origin: "http://localhost:3000",
          xRequestedWith: "XMLHttpRequest",
        }),
      );
      expect(result.ok).toBe(true);
    });

    it("allows PATCH with correct origin and X-Requested-With", () => {
      const result = validateCsrf(
        makeRequest({
          method: "PATCH",
          origin: "http://localhost:3000",
          xRequestedWith: "XMLHttpRequest",
        }),
      );
      expect(result.ok).toBe(true);
    });

    it("allows PUT with correct origin and X-Requested-With", () => {
      const result = validateCsrf(
        makeRequest({
          method: "PUT",
          origin: "http://localhost:3000",
          xRequestedWith: "XMLHttpRequest",
        }),
      );
      expect(result.ok).toBe(true);
    });

    it("allows DELETE with correct origin and X-Requested-With", () => {
      const result = validateCsrf(
        makeRequest({
          method: "DELETE",
          origin: "http://localhost:3000",
          xRequestedWith: "XMLHttpRequest",
        }),
      );
      expect(result.ok).toBe(true);
    });

    it("allows POST with correct referer (no origin) and X-Requested-With", () => {
      const result = validateCsrf(
        makeRequest({
          method: "POST",
          origin: null,
          referer: "http://localhost:3000/app/books/123",
          xRequestedWith: "XMLHttpRequest",
        }),
      );
      expect(result.ok).toBe(true);
    });

    it("accepts any non-empty X-Requested-With value", () => {
      const result = validateCsrf(
        makeRequest({
          method: "POST",
          origin: "http://localhost:3000",
          xRequestedWith: "fetch",
        }),
      );
      expect(result.ok).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Invalid origin — should reject
  // -------------------------------------------------------------------------

  describe("origin mismatch", () => {
    it("rejects POST from a different origin", () => {
      const result = validateCsrf(
        makeRequest({
          method: "POST",
          origin: "https://evil.com",
          xRequestedWith: "XMLHttpRequest",
        }),
      );
      expect(result.ok).toBe(false);
      expect((result as Extract<CsrfResult, { ok: false }>).reason).toBe("Origin mismatch");
    });

    it("rejects PATCH from a different origin", () => {
      const result = validateCsrf(
        makeRequest({
          method: "PATCH",
          origin: "https://attacker.example",
          xRequestedWith: "XMLHttpRequest",
        }),
      );
      expect(result.ok).toBe(false);
    });

    it("rejects POST with wrong referer (no origin header)", () => {
      const result = validateCsrf(
        makeRequest({
          method: "POST",
          origin: null,
          referer: "https://evil.com/attack-page",
          xRequestedWith: "XMLHttpRequest",
        }),
      );
      expect(result.ok).toBe(false);
      expect((result as Extract<CsrfResult, { ok: false }>).reason).toBe("Origin mismatch");
    });
  });

  // -------------------------------------------------------------------------
  // Missing headers — should reject
  // -------------------------------------------------------------------------

  describe("missing headers", () => {
    it("rejects POST with no origin and no referer", () => {
      const result = validateCsrf(
        makeRequest({
          method: "POST",
          origin: null,
          referer: null,
          xRequestedWith: "XMLHttpRequest",
        }),
      );
      expect(result.ok).toBe(false);
      expect((result as Extract<CsrfResult, { ok: false }>).reason).toBe(
        "Missing Origin and Referer headers",
      );
    });

    it("rejects POST with correct origin but no X-Requested-With", () => {
      const result = validateCsrf(
        makeRequest({
          method: "POST",
          origin: "http://localhost:3000",
          xRequestedWith: null,
        }),
      );
      expect(result.ok).toBe(false);
      expect((result as Extract<CsrfResult, { ok: false }>).reason).toBe(
        "Missing X-Requested-With header",
      );
    });

    it("rejects DELETE with correct origin but no X-Requested-With", () => {
      const result = validateCsrf(
        makeRequest({
          method: "DELETE",
          origin: "http://localhost:3000",
          xRequestedWith: null,
        }),
      );
      expect(result.ok).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Edge cases
  // -------------------------------------------------------------------------

  describe("edge cases", () => {
    it("rejects POST with malformed referer URL", () => {
      const result = validateCsrf(
        makeRequest({
          method: "POST",
          origin: null,
          referer: "not-a-url",
          xRequestedWith: "XMLHttpRequest",
        }),
      );
      // Malformed referer → originFromReferer returns null → treated as missing
      expect(result.ok).toBe(false);
    });

    it("rejects POST with empty origin string", () => {
      // Some proxies send an empty origin; treat as missing
      const result = validateCsrf(
        makeRequest({
          method: "POST",
          origin: "",
          xRequestedWith: "XMLHttpRequest",
        }),
      );
      // Empty string doesn't match allowed origin
      expect(result.ok).toBe(false);
    });

    it("rejects POST with origin that is a prefix of the allowed origin", () => {
      const result = validateCsrf(
        makeRequest({
          method: "POST",
          origin: "http://localhost:300",
          xRequestedWith: "XMLHttpRequest",
        }),
      );
      expect(result.ok).toBe(false);
    });

    it("rejects POST with origin that extends the allowed origin", () => {
      const result = validateCsrf(
        makeRequest({
          method: "POST",
          origin: "http://localhost:30000",
          xRequestedWith: "XMLHttpRequest",
        }),
      );
      expect(result.ok).toBe(false);
    });

    it("handles referer with path and query correctly", () => {
      const result = validateCsrf(
        makeRequest({
          method: "POST",
          origin: null,
          referer: "http://localhost:3000/app/books/abc?tab=analysis",
          xRequestedWith: "XMLHttpRequest",
        }),
      );
      expect(result.ok).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Coverage for all protected API routes
  // -------------------------------------------------------------------------

  describe("protected API routes", () => {
    const protectedRoutes = [
      { path: "/api/books/abc123/manuscript", method: "POST" },
      { path: "/api/books/abc123/analyze", method: "POST" },
      { path: "/api/books/abc123/ask", method: "POST" },
      { path: "/api/books/abc123/report", method: "POST" },
      { path: "/api/billing/checkout", method: "POST" },
      { path: "/api/billing/portal", method: "POST" },
      { path: "/api/issues/xyz789", method: "PATCH" },
    ];

    for (const { path, method } of protectedRoutes) {
      it(`requires CSRF headers for ${method} ${path}`, () => {
        // Without headers: should fail
        const without = validateCsrf(
          makeRequest({ method, pathname: path, origin: null, xRequestedWith: null }),
        );
        expect(without.ok).toBe(false);

        // With proper headers: should pass
        const withHeaders = validateCsrf(
          makeRequest({
            method,
            pathname: path,
            origin: "http://localhost:3000",
            xRequestedWith: "XMLHttpRequest",
          }),
        );
        expect(withHeaders.ok).toBe(true);
      });
    }
  });
});

// ---------------------------------------------------------------------------
// Proxy-level integration tests
// ---------------------------------------------------------------------------
// The actual proxy() function depends on Supabase createServerClient, which
// requires real credentials. These tests simulate the proxy's CORS+CSRF
// decision flow to verify the two layers interact correctly.

describe("proxy CORS + CSRF interaction", () => {
  /**
   * Simulates the proxy's decision logic for /api/ routes.
   * This mirrors the exact code path in src/proxy.ts lines 69-83.
   */
  function simulateProxyDecision(request: ReturnType<typeof makeRequest>): {
    action: "pass" | "cors-reject" | "csrf-reject";
    reason?: string;
  } {
    // Step 1: CORS check (mirrors applyCorsHeaders)
    const origin = request.headers.get("origin");
    const allowed = "http://localhost:3000"; // matches test env
    if (origin && origin !== allowed) {
      return { action: "cors-reject", reason: "Origin not allowed" };
    }

    // Step 2: CSRF check (mirrors validateCsrf call)
    const csrf = validateCsrf(request);
    if (!csrf.ok) {
      return { action: "csrf-reject", reason: csrf.reason };
    }

    return { action: "pass" };
  }

  it("cross-origin POST: CORS rejects before CSRF runs", () => {
    const result = simulateProxyDecision(
      makeRequest({
        method: "POST",
        origin: "https://evil.com",
        xRequestedWith: "XMLHttpRequest",
      }),
    );
    expect(result.action).toBe("cors-reject");
  });

  it("same-origin POST without X-Requested-With: CORS passes, CSRF rejects", () => {
    const result = simulateProxyDecision(
      makeRequest({
        method: "POST",
        origin: "http://localhost:3000",
        xRequestedWith: null,
      }),
    );
    expect(result.action).toBe("csrf-reject");
    expect(result.reason).toBe("Missing X-Requested-With header");
  });

  it("same-origin POST with X-Requested-With: both layers pass", () => {
    const result = simulateProxyDecision(
      makeRequest({
        method: "POST",
        origin: "http://localhost:3000",
        xRequestedWith: "XMLHttpRequest",
      }),
    );
    expect(result.action).toBe("pass");
  });

  it("OPTIONS preflight: CORS passes (sets headers), CSRF skips (safe method)", () => {
    const result = simulateProxyDecision(
      makeRequest({
        method: "OPTIONS",
        origin: "http://localhost:3000",
      }),
    );
    expect(result.action).toBe("pass");
  });

  it("POST with no origin header: CORS passes (no cross-origin), CSRF rejects (missing origin+referer)", () => {
    const result = simulateProxyDecision(
      makeRequest({
        method: "POST",
        origin: null,
        referer: null,
        xRequestedWith: "XMLHttpRequest",
      }),
    );
    // CORS only rejects when origin IS present but doesn't match.
    // CSRF catches the case where origin+referer are both missing.
    expect(result.action).toBe("csrf-reject");
    expect(result.reason).toBe("Missing Origin and Referer headers");
  });

  it("exempt route with cross-origin: CORS rejects regardless of CSRF exemption", () => {
    const result = simulateProxyDecision(
      makeRequest({
        method: "POST",
        pathname: "/api/stripe/webhook",
        origin: "https://evil.com",
      }),
    );
    // CORS runs first and rejects the foreign origin
    expect(result.action).toBe("cors-reject");
  });

  it("GET request with cross-origin: CORS passes (sets headers), CSRF skips (safe method)", () => {
    // Cross-origin GET with matching origin — CORS allows, CSRF skips
    const result = simulateProxyDecision(
      makeRequest({
        method: "GET",
        origin: "http://localhost:3000",
      }),
    );
    expect(result.action).toBe("pass");
  });
});

// ---------------------------------------------------------------------------
// Proxy matcher verification tests
// ---------------------------------------------------------------------------

describe("proxy matcher coverage", () => {
  // Updated matcher regex with boundary-aware exclusions:
  // /api/((?!stripe/webhook($|/)|free-check($|/)).*)
  // Only excludes the exact paths and their sub-paths, not prefix matches.

  const matcherRegex = /^\/api\/((?!stripe\/webhook(?:$|\/)|free-check(?:$|\/)).*)/;

  it("matches all protected API routes", () => {
    const protectedPaths = [
      "/api/books/abc123/manuscript",
      "/api/books/abc123/analyze",
      "/api/books/abc123/ask",
      "/api/books/abc123/report",
      "/api/billing/checkout",
      "/api/billing/portal",
      "/api/issues/xyz789",
      "/api/runs/abc123",
    ];
    for (const path of protectedPaths) {
      expect(matcherRegex.test(path)).toBe(true);
    }
  });

  it("excludes exact stripe webhook and free-check from proxy", () => {
    expect(matcherRegex.test("/api/stripe/webhook")).toBe(false);
    expect(matcherRegex.test("/api/free-check")).toBe(false);
  });

  it("excludes sub-paths of exempt routes", () => {
    expect(matcherRegex.test("/api/stripe/webhook/something")).toBe(false);
    expect(matcherRegex.test("/api/free-check/other")).toBe(false);
  });

  it("does NOT exclude routes that merely share a prefix with exempt routes", () => {
    // These are NOT the exempt routes — they must go through the proxy
    expect(matcherRegex.test("/api/free-check-admin")).toBe(true);
    expect(matcherRegex.test("/api/stripe/webhook-admin")).toBe(true);
  });

  it("does not exclude routes that contain exempt names in other positions", () => {
    expect(matcherRegex.test("/api/billing/stripe-status")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Client-side apiFetch tests
// ---------------------------------------------------------------------------

describe("apiFetch", () => {
  // These tests verify the client-side wrapper adds the correct header.
  // We mock global.fetch to inspect what headers are sent.

  const originalFetch = globalThis.fetch;

  let capturedInit: RequestInit | undefined;

  function installMock() {
    capturedInit = undefined;
    globalThis.fetch = ((_input: unknown, init?: RequestInit) => {
      capturedInit = init;
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as typeof fetch;
  }

  function restoreMock() {
    globalThis.fetch = originalFetch;
  }

  // Dynamic import so the module uses our mock.
  it("adds X-Requested-With to POST requests", async () => {
    installMock();
    try {
      const { apiFetch } = await import("@/lib/api/client");
      await apiFetch("/api/books/123/analyze", { method: "POST" });
      const headers = new Headers(capturedInit?.headers);
      expect(headers.get("X-Requested-With")).toBe("XMLHttpRequest");
    } finally {
      restoreMock();
    }
  });

  it("adds X-Requested-With to PATCH requests", async () => {
    installMock();
    try {
      const { apiFetch } = await import("@/lib/api/client");
      await apiFetch("/api/issues/abc", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const headers = new Headers(capturedInit?.headers);
      expect(headers.get("X-Requested-With")).toBe("XMLHttpRequest");
      // Preserves existing headers
      expect(headers.get("content-type")).toBe("application/json");
    } finally {
      restoreMock();
    }
  });

  it("does not add X-Requested-With to GET requests", async () => {
    installMock();
    try {
      const { apiFetch } = await import("@/lib/api/client");
      await apiFetch("/api/runs/123");
      // GET is the default; no init.method set
      const headers = capturedInit?.headers
        ? new Headers(capturedInit.headers)
        : new Headers();
      expect(headers.has("X-Requested-With")).toBe(false);
    } finally {
      restoreMock();
    }
  });

  it("does not override an existing X-Requested-With header", async () => {
    installMock();
    try {
      const { apiFetch } = await import("@/lib/api/client");
      await apiFetch("/api/books/123/analyze", {
        method: "POST",
        headers: { "X-Requested-With": "custom-value" },
      });
      const headers = new Headers(capturedInit?.headers);
      expect(headers.get("X-Requested-With")).toBe("custom-value");
    } finally {
      restoreMock();
    }
  });
});

// ---------------------------------------------------------------------------
// Production origin configuration validation
// ---------------------------------------------------------------------------

describe("getAllowedOrigin (production configuration guard)", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    // Restore environment
    process.env = { ...originalEnv };
    vi.unstubAllEnvs();
    // Clear module cache so each test gets a fresh import
    vi.resetModules();
  });

  async function importGetAllowedOrigin() {
    const mod = await import("@/lib/api/origin");
    return mod.getAllowedOrigin;
  }

  it("returns NEXT_PUBLIC_SITE_URL when set (strips trailing slash)", async () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://verse.example.com/";
    const getAllowed = await importGetAllowedOrigin();
    expect(getAllowed()).toBe("https://verse.example.com");
  });

  it("returns NEXT_PUBLIC_SITE_URL with port when set", async () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://verse.example.com:8443";
    const getAllowed = await importGetAllowedOrigin();
    expect(getAllowed()).toBe("https://verse.example.com:8443");
  });

  it("falls back to VERCEL_PROJECT_PRODUCTION_URL with https", async () => {
    delete process.env.NEXT_PUBLIC_SITE_URL;
    process.env.VERCEL_PROJECT_PRODUCTION_URL = "verse.vercel.app";
    const getAllowed = await importGetAllowedOrigin();
    expect(getAllowed()).toBe("https://verse.vercel.app");
  });

  it("falls back to localhost:3000 in development", async () => {
    delete process.env.NEXT_PUBLIC_SITE_URL;
    delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    vi.stubEnv("NODE_ENV", "development");
    const getAllowed = await importGetAllowedOrigin();
    expect(getAllowed()).toBe("http://localhost:3000");
  });

  it("throws in production when no origin is configured", async () => {
    delete process.env.NEXT_PUBLIC_SITE_URL;
    delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    vi.stubEnv("NODE_ENV", "production");
    const getAllowed = await importGetAllowedOrigin();
    expect(() => getAllowed()).toThrow("Missing trusted origin configuration in production");
  });

  it("throws when NEXT_PUBLIC_SITE_URL is malformed", async () => {
    process.env.NEXT_PUBLIC_SITE_URL = "not-a-url";
    const getAllowed = await importGetAllowedOrigin();
    expect(() => getAllowed()).toThrow("NEXT_PUBLIC_SITE_URL is not a valid origin");
  });

  it("throws when NEXT_PUBLIC_SITE_URL has unsupported protocol", async () => {
    process.env.NEXT_PUBLIC_SITE_URL = "ftp://files.example.com";
    const getAllowed = await importGetAllowedOrigin();
    expect(() => getAllowed()).toThrow("NEXT_PUBLIC_SITE_URL is not a valid origin");
  });

  it("throws when NEXT_PUBLIC_SITE_URL has a path", async () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://verse.example.com/app";
    const getAllowed = await importGetAllowedOrigin();
    expect(() => getAllowed()).toThrow("NEXT_PUBLIC_SITE_URL is not a valid origin");
  });

  it("throws when VERCEL_PROJECT_PRODUCTION_URL is malformed", async () => {
    delete process.env.NEXT_PUBLIC_SITE_URL;
    process.env.VERCEL_PROJECT_PRODUCTION_URL = "://bad";
    const getAllowed = await importGetAllowedOrigin();
    expect(() => getAllowed()).toThrow("VERCEL_PROJECT_PRODUCTION_URL is not a valid hostname");
  });

  it("accepts http for NEXT_PUBLIC_SITE_URL (local dev override)", async () => {
    process.env.NEXT_PUBLIC_SITE_URL = "http://localhost:4000";
    const getAllowed = await importGetAllowedOrigin();
    expect(getAllowed()).toBe("http://localhost:4000");
  });
});
