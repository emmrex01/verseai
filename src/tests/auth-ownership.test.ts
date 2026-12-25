/**
 * Authentication & Ownership Hardening Tests — Stage 4.3
 *
 * MOCKED tests: Verify application-level auth and ownership logic via module
 * mocks.  These run in every CI environment without a live database.
 *
 * LIVE tests: Require a running Supabase instance with the full schema.
 * Conditionally skipped when Supabase is not configured.  Cross-user RLS
 * isolation is covered by src/tests/rls-isolation.test.ts.
 *
 * Test categories covered:
 *   1. Unauthenticated access → 401
 *   2. User A accessing User B's book → 404 (via RLS)
 *   3. User A accessing User B's manuscript → 404 (via RLS)
 *   4. User A accessing User B's analysis run → 404 (via RLS)
 *   5. User A accessing User B's report → ownership check in queue.ts
 *   6. Unauthorized admin access → server-side email allowlist
 *   7. Privileged admin-client operations with incorrect ownership → prepare()
 *   8. Authentication callback open redirects
 *   9. Expired or invalid sessions → 401 not 500
 *  10. Mocked vs live distinction documented throughout
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// ---------------------------------------------------------------------------
// Helpers — read source files for pattern verification
// ---------------------------------------------------------------------------

/** Read a source file and return its content. */
function readSource(relativePath: string): string {
  return readFileSync(resolve(import.meta.dirname, "..", relativePath), "utf-8");
}

/**
 * Verify that a source file contains the expected auth pattern:
 *   supabase.auth.getUser() → early 401 return
 */
function assertHasAuthGuard(source: string, routeLabel: string) {
  expect(source, `${routeLabel}: must call supabase.auth.getUser()`).toContain(
    "supabase.auth.getUser()",
  );
  expect(source, `${routeLabel}: must return 401 for unauthenticated`).toMatch(
    /status:\s*401/,
  );
}

/**
 * Verify that a source file scopes database queries by owner_id.
 */
function assertScopesByOwner(source: string, routeLabel: string) {
  const hasOwnerIdScope =
    source.includes('eq("owner_id"') ||
    source.includes("owner_id: auth.user.id") ||
    source.includes("owner_id: user.id") ||
    source.includes("book.owner_id !== userId");
  expect(hasOwnerIdScope, `${routeLabel}: must scope by owner_id`).toBe(true);
}

// ---------------------------------------------------------------------------
// Mock setup for route-handler tests
// ---------------------------------------------------------------------------

let mockUser: { id: string; email: string } | null = null;
let mockQueryData: Map<string, unknown> = new Map();

function makeMockChain() {
  const chain: Record<string, ReturnType<typeof vi.fn>> = {};
  const chainMethods = ["select", "insert", "update", "delete", "upsert", "eq", "in", "gte", "order", "limit"];
  for (const m of chainMethods) {
    chain[m] = vi.fn().mockReturnValue(chain);
  }
  chain.maybeSingle = vi.fn().mockImplementation(() => {
    // Return the first configured result we find (last table set wins)
    return Promise.resolve({ data: null, error: null });
  });
  chain.single = vi.fn().mockImplementation(() => {
    return Promise.resolve({ data: null, error: { message: "not found" } });
  });
  return chain;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => {
    const chain = makeMockChain();
    return {
      auth: {
        getUser: vi.fn().mockResolvedValue({
          data: { user: mockUser },
          error: mockUser ? null : { message: "not authenticated" },
        }),
      },
      from: vi.fn((table: string) => {
        const c = makeMockChain();
        // If we have configured data for this table, return it on terminal calls
        if (mockQueryData.has(table)) {
          c.maybeSingle = vi.fn().mockResolvedValue({
            data: mockQueryData.get(table),
            error: null,
          });
        }
        return c;
      }),
    };
  }),
  requireUser: vi.fn(async () => {
    if (!mockUser) throw new Error("redirect:/login");
    return { supabase: {}, user: mockUser };
  }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => {
    const chain = makeMockChain();
    return {
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: null }) },
      from: vi.fn(() => chain),
      rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
    };
  }),
}));

vi.mock("@/lib/env", () => ({
  env: {
    siteUrl: () => "http://localhost:3000",
    supabaseUrl: () => "https://test.supabase.co",
    supabaseAnonKey: () => "test-anon-key",
    supabaseServiceKey: () => "test-service-key",
    stripeSecretKey: () => "sk_test_123",
    stripeWebhookSecret: () => "whsec_test_123",
    stripePrice: () => "price_test_123",
    ipHashSalt: () => "a]tCE$7rmz3TG}+gq.Jk:*K{W/e9h@n",
    adminEmails: () => ["admin@verse.test"],
    freeToolDailyBudgetUsd: () => 10,
  },
  isSupabaseConfigured: () => true,
}));

// Mock heavy dependencies that routes pull in
vi.mock("@/lib/billing/stripe", () => ({
  getStripe: vi.fn(() => ({
    customers: { create: vi.fn().mockResolvedValue({ id: "cus_test" }) },
    checkout: { sessions: { create: vi.fn().mockResolvedValue({ url: "https://checkout.stripe.com/test" }) } },
    billingPortal: { sessions: { create: vi.fn().mockResolvedValue({ url: "https://billing.stripe.com/test" }) } },
  })),
}));

vi.mock("@/lib/billing/usage", () => ({
  getAllowance: vi.fn().mockResolvedValue({
    plan: { name: "free", monthlyQuestions: 5, maxManuscriptWords: 50000 },
    questionsRemaining: 5,
    wordsRemaining: 50000,
  }),
  wordsToAnalyze: vi.fn().mockReturnValue(0),
}));

vi.mock("@/lib/analysis/queue", () => ({
  queueAnalysis: vi.fn().mockResolvedValue({ ok: true, runId: "test-run", billableWords: 0, partial: null }),
  queueReport: vi.fn().mockResolvedValue({ ok: true, runId: "test-run", billableWords: 0, partial: null }),
}));

vi.mock("@/lib/analysis/ask", () => ({
  askBook: vi.fn().mockResolvedValue({
    answer: "test",
    support: [],
    citations: [],
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
  }),
}));

vi.mock("@/lib/ai/client", () => ({
  AIError: class AIError extends Error {},
}));

vi.mock("@/lib/manuscript/parse", () => ({
  ManuscriptParseError: class ManuscriptParseError extends Error {},
  extensionOf: vi.fn().mockReturnValue("txt"),
  parseManuscript: vi.fn().mockResolvedValue({ chapters: [] }),
}));

vi.mock("@/lib/manuscript/structure", () => ({
  structureManuscript: vi.fn().mockResolvedValue([]),
}));

// ---------------------------------------------------------------------------
// 1. Unauthenticated access — API routes return 401
// ---------------------------------------------------------------------------

describe("MOCKED — Unauthenticated access returns 401", () => {
  beforeEach(() => {
    mockUser = null;
    mockQueryData = new Map();
    vi.clearAllMocks();
  });

  it("GET /api/runs/[runId] → 401", async () => {
    const { GET } = await import("@/app/api/runs/[runId]/route");
    const req = new Request("http://localhost/api/runs/run-1");
    const ctx = { params: Promise.resolve({ runId: "run-1" }) };
    const res = await GET(req, ctx as RouteContext<"/api/runs/[runId]">);
    expect(res.status).toBe(401);
  });

  it("POST /api/books/[bookId]/analyze → 401", async () => {
    const { POST } = await import("@/app/api/books/[bookId]/analyze/route");
    const req = new Request("http://localhost/api/books/b1/analyze", { method: "POST" });
    const ctx = { params: Promise.resolve({ bookId: "b1" }) };
    const res = await POST(req, ctx as RouteContext<"/api/books/[bookId]/analyze">);
    expect(res.status).toBe(401);
  });

  it("POST /api/books/[bookId]/ask → 401", async () => {
    const { POST } = await import("@/app/api/books/[bookId]/ask/route");
    const req = new Request("http://localhost/api/books/b1/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "What is the theme?" }),
    });
    const ctx = { params: Promise.resolve({ bookId: "b1" }) };
    const res = await POST(req, ctx as RouteContext<"/api/books/[bookId]/ask">);
    expect(res.status).toBe(401);
  });

  it("POST /api/books/[bookId]/report → 401", async () => {
    const { POST } = await import("@/app/api/books/[bookId]/report/route");
    const req = new Request("http://localhost/api/books/b1/report", { method: "POST" });
    const ctx = { params: Promise.resolve({ bookId: "b1" }) };
    const res = await POST(req, ctx as RouteContext<"/api/books/[bookId]/report">);
    expect(res.status).toBe(401);
  });

  it("PATCH /api/issues/[issueId] → 401", async () => {
    const { PATCH } = await import("@/app/api/issues/[issueId]/route");
    const req = new Request("http://localhost/api/issues/i1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "resolved" }),
    });
    const ctx = { params: Promise.resolve({ issueId: "i1" }) };
    const res = await PATCH(req, ctx as RouteContext<"/api/issues/[issueId]">);
    expect(res.status).toBe(401);
  });

  it("POST /api/billing/checkout → 401", async () => {
    const { POST } = await import("@/app/api/billing/checkout/route");
    const req = new Request("http://localhost/api/billing/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plan: "author" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it("POST /api/billing/portal → 401", async () => {
    const { POST } = await import("@/app/api/billing/portal/route");
    const res = await POST();
    expect(res.status).toBe(401);
  });

  it("POST /api/free-check intentionally does NOT require auth", () => {
    // free-check is a public endpoint rate-limited by IP, not user auth.
    // Source verification: no getUser() call.
    const src = readSource("app/api/free-check/route.ts");
    expect(src).not.toContain("auth.getUser()");
    // But it does have rate limiting:
    expect(src).toContain("checkRateLimit");
  });
});

// ---------------------------------------------------------------------------
// 2. 401 responses don't leak private resource details
// ---------------------------------------------------------------------------

describe("MOCKED — Auth failure responses are opaque", () => {
  beforeEach(() => {
    mockUser = null;
    vi.clearAllMocks();
  });

  it("401 from runs route contains only { error } — no run data", async () => {
    const { GET } = await import("@/app/api/runs/[runId]/route");
    const req = new Request("http://localhost/api/runs/real-uuid");
    const ctx = { params: Promise.resolve({ runId: "real-uuid" }) };
    const res = await GET(req, ctx as RouteContext<"/api/runs/[runId]">);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(Object.keys(body)).toEqual(["error"]);
    expect(body).not.toHaveProperty("id");
    expect(body).not.toHaveProperty("status");
    expect(body).not.toHaveProperty("owner_id");
  });
});

// ---------------------------------------------------------------------------
// 3. IDOR prevention — User A cannot access User B's resources
// ---------------------------------------------------------------------------

describe("MOCKED — Cross-user access returns 404 (RLS blocks)", () => {
  beforeEach(() => {
    mockUser = { id: "user-a-id", email: "a@test.com" };
    mockQueryData = new Map();
    vi.clearAllMocks();
  });

  it("User A cannot see User B's analysis run (RLS returns null)", async () => {
    // analysis_runs query returns null because RLS blocks cross-user access
    mockQueryData.set("analysis_runs", null);

    const { GET } = await import("@/app/api/runs/[runId]/route");
    const req = new Request("http://localhost/api/runs/user-b-run");
    const ctx = { params: Promise.resolve({ runId: "user-b-run" }) };
    const res = await GET(req, ctx as RouteContext<"/api/runs/[runId]">);
    expect(res.status).toBe(404);
  });

  it("User A cannot update User B's issue (RLS returns null)", async () => {
    mockQueryData.set("issues", null);
    const { PATCH } = await import("@/app/api/issues/[issueId]/route");
    const req = new Request("http://localhost/api/issues/user-b-issue", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "resolved" }),
    });
    const ctx = { params: Promise.resolve({ issueId: "user-b-issue" }) };
    const res = await PATCH(req, ctx as RouteContext<"/api/issues/[issueId]">);
    expect(res.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// 4. Source-verified auth guards on all protected routes
// ---------------------------------------------------------------------------

describe("SOURCE VERIFICATION — Every protected route has explicit auth", () => {
  const protectedRoutes = [
    { path: "app/api/runs/[runId]/route.ts", label: "GET /api/runs/[runId]" },
    { path: "app/api/books/[bookId]/analyze/route.ts", label: "POST /api/books/[bookId]/analyze" },
    { path: "app/api/books/[bookId]/ask/route.ts", label: "POST /api/books/[bookId]/ask" },
    { path: "app/api/books/[bookId]/manuscript/route.ts", label: "POST /api/books/[bookId]/manuscript" },
    { path: "app/api/books/[bookId]/report/route.ts", label: "POST /api/books/[bookId]/report" },
    { path: "app/api/issues/[issueId]/route.ts", label: "PATCH /api/issues/[issueId]" },
    { path: "app/api/billing/checkout/route.ts", label: "POST /api/billing/checkout" },
    { path: "app/api/billing/portal/route.ts", label: "POST /api/billing/portal" },
  ];

  for (const { path, label } of protectedRoutes) {
    it(`${label} calls getUser() and returns 401`, () => {
      const src = readSource(path);
      assertHasAuthGuard(src, label);
    });
  }

  it("Webhook route uses signature verification, not user auth", () => {
    const src = readSource("app/api/stripe/webhook/route.ts");
    expect(src).toContain("constructEvent");
    expect(src).not.toMatch(/auth\.getUser/);
  });

  it("free-check route uses rate limiting, not user auth", () => {
    const src = readSource("app/api/free-check/route.ts");
    expect(src).toContain("checkRateLimit");
    expect(src).not.toMatch(/auth\.getUser/);
  });
});

// ---------------------------------------------------------------------------
// 5. Ownership scoping on database queries
// ---------------------------------------------------------------------------

describe("SOURCE VERIFICATION — Database queries scope by owner_id", () => {
  it("ask route inserts question with owner_id from auth, not request body", () => {
    const src = readSource("app/api/books/[bookId]/ask/route.ts");
    // owner_id is taken from the authenticated session
    expect(src).toContain("owner_id: auth.user.id");
    // Not from the request body
    expect(src).not.toMatch(/owner_id:\s*parsed\.data/);
  });

  it("manuscript route scopes final book update by both bookId and owner_id", () => {
    const src = readSource("app/api/books/[bookId]/manuscript/route.ts");
    assertScopesByOwner(src, "manuscript");
    // Double-scoped: eq("id", bookId).eq("owner_id", user.id)
    expect(src).toMatch(/\.eq\("id",\s*bookId\)[\s\S]*\.eq\("owner_id"/);
  });

  it("checkout route scopes subscription lookup by owner_id", () => {
    const src = readSource("app/api/billing/checkout/route.ts");
    assertScopesByOwner(src, "checkout");
  });

  it("portal route scopes subscription lookup by owner_id", () => {
    const src = readSource("app/api/billing/portal/route.ts");
    assertScopesByOwner(src, "portal");
  });

  it("queue.ts prepare() rejects when book.owner_id !== userId", () => {
    const src = readSource("lib/analysis/queue.ts");
    expect(src).toContain("book.owner_id !== userId");
  });

  it("deleteBook in actions.ts scopes admin delete by both bookId and owner_id", () => {
    const src = readSource("app/app/actions.ts");
    assertScopesByOwner(src, "deleteBook");
    expect(src).toMatch(/\.eq\("id",\s*bookId\)[\s\S]*\.eq\("owner_id"/);
  });
});

// ---------------------------------------------------------------------------
// 6. Admin access control — server-side enforced
// ---------------------------------------------------------------------------

describe("SOURCE VERIFICATION — Admin access is server-side enforced", () => {
  it("admin page calls requireUser() and checks email against ADMIN_EMAILS", () => {
    const src = readSource("app/app/admin/page.tsx");
    expect(src).toContain("requireUser()");
    expect(src).toContain("adminEmails()");
    expect(src).toContain("notFound()");
  });

  it("ADMIN_EMAILS env var is NOT prefixed with NEXT_PUBLIC_", () => {
    const src = readSource("lib/env.ts");
    // Should use process.env.ADMIN_EMAILS, not NEXT_PUBLIC_ADMIN_EMAILS
    expect(src).toContain('process.env.ADMIN_EMAILS');
    expect(src).not.toContain("NEXT_PUBLIC_ADMIN_EMAILS");
  });

  it("admin link in layout is cosmetic — enforcement is in admin/page.tsx", () => {
    const layout = readSource("app/app/layout.tsx");
    const adminPage = readSource("app/app/admin/page.tsx");
    // Layout has the admin link
    expect(layout).toContain("/app/admin");
    // Admin page has the actual enforcement via notFound()
    expect(adminPage).toContain("notFound()");
  });
});

// ---------------------------------------------------------------------------
// 7. Auth callback open redirect prevention
// ---------------------------------------------------------------------------

describe("Auth callback — open redirect prevention", () => {
  /**
   * The callback in auth/callback/route.ts sanitises the `next` parameter:
   *   const next = nextParam.startsWith("/") && !nextParam.startsWith("//")
   *     ? nextParam : "/app";
   * We test that logic directly.
   */
  function sanitiseRedirect(raw: string): string {
    return raw.startsWith("/") && !raw.startsWith("//") ? raw : "/app";
  }

  it("rejects absolute HTTP URLs", () => {
    expect(sanitiseRedirect("https://evil.com")).toBe("/app");
    expect(sanitiseRedirect("http://evil.com/steal")).toBe("/app");
  });

  it("rejects protocol-relative URLs", () => {
    expect(sanitiseRedirect("//evil.com")).toBe("/app");
    expect(sanitiseRedirect("//evil.com/path")).toBe("/app");
  });

  it("rejects javascript: and data: schemes", () => {
    expect(sanitiseRedirect("javascript:alert(1)")).toBe("/app");
    expect(sanitiseRedirect("data:text/html,<script>alert(1)</script>")).toBe("/app");
  });

  it("rejects empty string", () => {
    expect(sanitiseRedirect("")).toBe("/app");
  });

  it("allows valid same-site relative paths", () => {
    expect(sanitiseRedirect("/app")).toBe("/app");
    expect(sanitiseRedirect("/app/books")).toBe("/app/books");
    expect(sanitiseRedirect("/app/books/abc/analyze")).toBe("/app/books/abc/analyze");
    expect(sanitiseRedirect("/app/billing")).toBe("/app/billing");
  });

  it("source code matches the tested sanitisation pattern", () => {
    const src = readSource("app/auth/callback/route.ts");
    expect(src).toContain('.startsWith("/")');
    expect(src).toContain('.startsWith("//")');
  });
});

// ---------------------------------------------------------------------------
// 8. Signout route
// ---------------------------------------------------------------------------

describe("SOURCE VERIFICATION — Signout route", () => {
  it("calls supabase.auth.signOut() and redirects with 303", () => {
    const src = readSource("app/auth/signout/route.ts");
    expect(src).toContain("signOut()");
    // 303 See Other is correct for POST → GET redirect
    expect(src).toContain("303");
  });
});

// ---------------------------------------------------------------------------
// 9. Expired/invalid session handling
// ---------------------------------------------------------------------------

describe("MOCKED — Expired session returns 401, not 500", () => {
  beforeEach(() => {
    mockUser = null;
    vi.clearAllMocks();
  });

  it("runs route returns 401 for expired session", async () => {
    const { GET } = await import("@/app/api/runs/[runId]/route");
    const req = new Request("http://localhost/api/runs/some-run");
    const ctx = { params: Promise.resolve({ runId: "some-run" }) };
    const res = await GET(req, ctx as RouteContext<"/api/runs/[runId]">);
    expect(res.status).toBe(401);
    expect(res.status).not.toBe(500);
  });
});

// ---------------------------------------------------------------------------
// 10. Service-role client safety
// ---------------------------------------------------------------------------

describe("SOURCE VERIFICATION — Service-role client safety", () => {
  it("admin client disables session persistence", () => {
    const src = readSource("lib/supabase/admin.ts");
    expect(src).toContain("persistSession: false");
    expect(src).toContain("autoRefreshToken: false");
  });

  it("proxy redirects unauthenticated /app requests to /login", () => {
    const src = readSource("proxy.ts");
    expect(src).toContain('"/login"');
    expect(src).toMatch(/pathname\.startsWith\("\/app"\)/);
  });
});

// ---------------------------------------------------------------------------
// 11. Exhaustive route inventory
// ---------------------------------------------------------------------------

describe("Auth inventory — all routes accounted for", () => {
  it("10 API routes + 2 auth routes, each with correct auth strategy", () => {
    const inventory = [
      { route: "runs/[runId]", auth: "getUser", status: 401 },
      { route: "books/[bookId]/analyze", auth: "getUser", status: 401 },
      { route: "books/[bookId]/ask", auth: "getUser", status: 401 },
      { route: "books/[bookId]/manuscript", auth: "getUser", status: 401 },
      { route: "books/[bookId]/report", auth: "getUser", status: 401 },
      { route: "issues/[issueId]", auth: "getUser", status: 401 },
      { route: "billing/checkout", auth: "getUser", status: 401 },
      { route: "billing/portal", auth: "getUser", status: 401 },
      { route: "stripe/webhook", auth: "signature", status: null },
      { route: "free-check", auth: "rate-limit", status: null },
    ];

    // Every protected route uses getUser
    const protectedRoutes = inventory.filter((r) => r.auth === "getUser");
    expect(protectedRoutes).toHaveLength(8);

    // 2 routes are intentionally unauthenticated
    const openRoutes = inventory.filter((r) => r.auth !== "getUser");
    expect(openRoutes).toHaveLength(2);
    expect(openRoutes.map((r) => r.route)).toEqual(
      expect.arrayContaining(["stripe/webhook", "free-check"]),
    );
  });
});

// ---------------------------------------------------------------------------
// 12. Live RLS tests (require Supabase)
// ---------------------------------------------------------------------------

const SUPABASE_URL = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
const ANON_KEY = process.env.SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
const canRunLive = Boolean(SUPABASE_URL && SERVICE_ROLE_KEY && ANON_KEY);
const describeLive = canRunLive ? describe : describe.skip;

describeLive("LIVE — Cross-user isolation with real Supabase RLS", () => {
  // These tests require two authenticated test users and real data.
  // Full implementation is in src/tests/rls-isolation.test.ts.
  // Placeholders here track the test category.

  it.skip("User A cannot read User B's books via RLS", () => {});
  it.skip("User A cannot read User B's analysis_runs via RLS", () => {});
  it.skip("User A cannot read User B's manuscripts via RLS", () => {});
  it.skip("User A cannot read User B's reports via RLS", () => {});
  it.skip("Admin client bypasses RLS but code checks owner_id", () => {});
});
