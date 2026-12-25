/**
 * EXECUTION TESTS: each test imports and runs the real handler, page, server
 * action or queue function. Supabase, Stripe and AI calls are faked.
 * They do not prove anything about PostgreSQL RLS policies.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeClient, freshState, type FakeState } from "./helpers/fake-supabase";

const h = vi.hoisted(() => ({ state: null as unknown, adminClients: 0, stripe: vi.fn(), ask: vi.fn() }));
let state: FakeState;

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => fakeClient(h.state as FakeState, "user"),
  requireUser: async () => {
    const s = h.state as FakeState;
    if (!s.user) throw new Error("REDIRECT:/login");
    return { supabase: fakeClient(s, "user"), user: s.user };
  },
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => (h.adminClients++, fakeClient(h.state as FakeState, "admin")),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock("@/lib/billing/stripe", () => ({ getStripe: h.stripe }));
vi.mock("@/lib/analysis/ask", () => ({ askBook: h.ask }));

const A = { id: "user-a", email: "a@verse.test" };
const B = { id: "user-b", email: "b@verse.test" };

beforeEach(() => {
  state = freshState();
  h.state = state;
  h.adminClients = 0;
  h.stripe.mockReset();
  h.ask.mockReset();
  vi.stubEnv("ADMIN_EMAILS", "admin@verse.test");
});

const post = (body?: unknown, method = "POST") =>
  new Request("http://localhost/x", {
    method,
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
const ctx = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) });

const getRun = async (runId: string) => {
  const { GET } = await import("@/app/api/runs/[runId]/route");
  return GET(new Request("http://localhost/x"), ctx({ runId }));
};

const runOfB = { id: "run-b", owner_id: B.id, book_id: "book-b", status: "running", stage: "extract", progress: 40 };
const bookOfB = { id: "book-b", owner_id: B.id, current_version_id: "v1", title: "Secret Draft" };
const writes = () => state.calls.filter((c) => c.op !== "select");

describe("GET /api/runs/[runId]", () => {
  it("returns 401 without querying the run", async () => {
    state.tables.analysis_runs = [runOfB];
    const res = await getRun("run-b");
    expect(res.status).toBe(401);
    expect(Object.keys(await res.json())).toEqual(["error"]);
    expect(state.calls).toEqual([]);
  });

  it("does not return User B's run to User A (database rule imitated)", async () => {
    state.user = A;
    state.rls = true;
    state.tables.analysis_runs = [runOfB];
    const res = await getRun("run-b");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
  });

  it("does not return User B's run to User A even with no database rule", async () => {
    state.user = A;
    state.tables.analysis_runs = [runOfB];
    expect((await getRun("run-b")).status).toBe(404);
  });

  it("lets the owner retrieve their own run", async () => {
    state.user = B;
    state.rls = true;
    state.tables.analysis_runs = [runOfB];
    const res = await getRun("run-b");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: "run-b", status: "running", progress: 40 });
  });
});

describe("Unauthenticated requests are rejected before any data access", () => {
  const cases: [string, () => Promise<Response>][] = [
    ["POST analyze", async () => (await import("@/app/api/books/[bookId]/analyze/route")).POST(post(), ctx({ bookId: "book-b" }))],
    ["POST report", async () => (await import("@/app/api/books/[bookId]/report/route")).POST(post(), ctx({ bookId: "book-b" }))],
    ["POST ask", async () => (await import("@/app/api/books/[bookId]/ask/route")).POST(post({ question: "Who?" }), ctx({ bookId: "book-b" }))],
    ["POST manuscript", async () => (await import("@/app/api/books/[bookId]/manuscript/route")).POST(post(), ctx({ bookId: "book-b" }))],
    ["PATCH issue", async () => (await import("@/app/api/issues/[issueId]/route")).PATCH(post({ status: "resolved" }, "PATCH"), ctx({ issueId: "i1" }))],
    ["POST checkout", async () => (await import("@/app/api/billing/checkout/route")).POST(post({ plan: "author" }))],
    ["POST portal", async () => (await import("@/app/api/billing/portal/route")).POST()],
  ];

  it.each(cases)("%s returns 401 with no database, service-role or Stripe calls", async (_name, call) => {
    const res = await call();
    expect(res.status).toBe(401);
    expect(state.calls).toEqual([]);
    expect(h.adminClients).toBe(0);
    expect(h.stripe).not.toHaveBeenCalled();
  });
});

describe("Ownership failure prevents privileged operations", () => {
  beforeEach(() => {
    state.user = A;
    state.tables.books = [bookOfB];
  });

  it.each(["analyze", "report"] as const)("POST %s on User B's book queues nothing (real queue.ts, no database rule)", async (kind) => {
    const mod = kind === "analyze" ? await import("@/app/api/books/[bookId]/analyze/route") : await import("@/app/api/books/[bookId]/report/route");
    const res = await mod.POST(post(), ctx({ bookId: "book-b" }));
    expect(res.status).toBe(404);
    expect(writes()).toEqual([]);
    expect(state.calls.map((c) => c.target)).toEqual(["books"]);
  });

  it("POST ask on User B's book: no AI call and no service-role client (database rule imitated)", async () => {
    state.rls = true;
    const { POST } = await import("@/app/api/books/[bookId]/ask/route");
    const res = await POST(post({ question: "Who is the villain?" }), ctx({ bookId: "book-b" }));
    expect(res.status).toBe(404);
    expect(h.ask).not.toHaveBeenCalled();
    expect(h.adminClients).toBe(0);
  });

  it("POST manuscript on User B's book: no service-role client (database rule imitated)", async () => {
    state.rls = true;
    const { POST } = await import("@/app/api/books/[bookId]/manuscript/route");
    const res = await POST(post(), ctx({ bookId: "book-b" }));
    expect(res.status).toBe(404);
    expect(h.adminClients).toBe(0);
  });

  it("PATCH issue owned by User B changes no dismissals (database rule imitated)", async () => {
    state.rls = true;
    state.tables.issues = [{ id: "i1", owner_id: B.id, book_id: "book-b", fingerprint: "f" }];
    const { PATCH } = await import("@/app/api/issues/[issueId]/route");
    const res = await PATCH(post({ status: "dismissed" }, "PATCH"), ctx({ issueId: "i1" }));
    expect(res.status).toBe(404);
    expect(state.calls.map((c) => c.target)).toEqual(["issues"]);
  });

  it("deleteBook on a book the user cannot see deletes nothing (database rule imitated)", async () => {
    state.rls = true;
    const { deleteBook } = await import("@/app/app/actions");
    const form = new FormData();
    form.set("bookId", "book-b");
    form.set("confirm", "Secret Draft");
    await expect(deleteBook(form)).rejects.toThrow("REDIRECT:/app");
    expect(h.adminClients).toBe(0);
  });
});

describe("Owner paths still work", () => {
  beforeEach(() => {
    state.tables.manuscript_versions = [{ id: "v1", book_id: "book-b", owner_id: B.id }];
  });

  it("deleteBook removes the owner's files and rows", async () => {
    state.user = B;
    state.tables.books = [bookOfB];
    const { deleteBook } = await import("@/app/app/actions");
    const form = new FormData();
    form.set("bookId", "book-b");
    form.set("confirm", "Secret Draft");
    await expect(deleteBook(form)).rejects.toThrow("REDIRECT:/app?deleted=1");
    expect(state.calls.find((c) => c.op === "storage.remove")?.target).toBe("user-b/book-b/v1.docx");
    expect(state.calls.find((c) => c.op === "delete")?.filters).toEqual([["id", "book-b"], ["owner_id", "user-b"]]);
  });

  it("POST analyze queues a run for the owner", async () => {
    state.user = B;
    state.tables.books = [bookOfB];
    const { POST } = await import("@/app/api/books/[bookId]/analyze/route");
    const res = await POST(post(), ctx({ bookId: "book-b" }));
    expect(res.status).toBe(200);
    const run = writes().find((c) => c.target === "analysis_runs");
    expect(run?.payload).toMatchObject({ book_id: "book-b", owner_id: "user-b" });
  });

  it("POST ask saves the question under the session user, ignoring a forged owner_id", async () => {
    state.user = B;
    state.tables.books = [bookOfB];
    h.ask.mockResolvedValue({ answer: "a", support: [], citations: [], usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 } });
    const { POST } = await import("@/app/api/books/[bookId]/ask/route");
    const res = await POST(post({ question: "Who is it?", owner_id: "user-a" }), ctx({ bookId: "book-b" }));
    expect(res.status).toBe(200);
    const saved = writes().filter((c) => c.client === "admin");
    expect(saved).toHaveLength(2);
    for (const c of saved) expect(c.payload).toMatchObject({ owner_id: "user-b" });
  });
});

describe("Admin page", () => {
  const load = async () => (await import("@/app/app/admin/page")).default();

  it("sends a signed-out visitor to login without using the service role", async () => {
    await expect(load()).rejects.toThrow("REDIRECT:/login");
    expect(h.adminClients).toBe(0);
  });

  it("returns not-found for a non-admin without using the service role", async () => {
    state.user = A;
    await expect(load()).rejects.toThrow("NOT_FOUND");
    expect(h.adminClients).toBe(0);
  });

  it("loads metrics for an allow-listed admin", async () => {
    state.user = { id: "root", email: "Admin@verse.test" };
    await expect(load()).resolves.toBeTruthy();
    expect(state.calls.map((c) => c.target)).toEqual(["admin_metrics"]);
  });
});

describe("GET /auth/callback redirects", () => {
  const go = async (next: string, code = "good") => {
    const { GET } = await import("@/app/auth/callback/route");
    const url = `https://verse.test/auth/callback?code=${code}&next=${encodeURIComponent(next)}`;
    return (await GET(new Request(url))).headers.get("location");
  };

  it.each([
    ["absolute URL", "https://evil.com"],
    ["protocol-relative", "//evil.com"],
    ["javascript scheme", "javascript:alert(1)"],
    ["backslash", "/\\evil.com"],
    ["backslash then slash", "/\\/evil.com"],
    ["embedded tab", "/\t/evil.com"],
    ["embedded newline", "/\n/evil.com"],
  ])("rejects %s", async (_name, next) => {
    expect(await go(next)).toBe("https://verse.test/app");
  });

  it("keeps a same-site path and query", async () => {
    expect(await go("/app/billing?plan=pro")).toBe("https://verse.test/app/billing?plan=pro");
  });

  it("goes to the login error page when the code is rejected", async () => {
    expect(await go("/app", "bad")).toBe("https://verse.test/login?error=auth");
  });
});

describe("Application owner filters hold with no database rule", () => {
  beforeEach(() => {
    state.user = A;
    state.tables.books = [bookOfB];
  });

  it("POST ask on User B's book is refused before any AI call", async () => {
    const { POST } = await import("@/app/api/books/[bookId]/ask/route");
    const res = await POST(post({ question: "Who is the villain?" }), ctx({ bookId: "book-b" }));
    expect(res.status).toBe(404);
    expect(h.ask).not.toHaveBeenCalled();
    expect(h.adminClients).toBe(0);
  });

  it("POST manuscript on User B's book never creates a service-role client", async () => {
    const { POST } = await import("@/app/api/books/[bookId]/manuscript/route");
    const res = await POST(post(), ctx({ bookId: "book-b" }));
    expect(res.status).toBe(404);
    expect(h.adminClients).toBe(0);
  });

  it("PATCH on User B's issue is refused and touches no dismissals", async () => {
    state.tables.issues = [{ id: "i1", owner_id: B.id, book_id: "book-b", fingerprint: "f" }];
    const { PATCH } = await import("@/app/api/issues/[issueId]/route");
    const res = await PATCH(post({ status: "dismissed" }, "PATCH"), ctx({ issueId: "i1" }));
    expect(res.status).toBe(404);
    expect(state.calls.map((c) => c.target)).toEqual(["issues"]);
  });

  it("PATCH by the owner scopes the dismissal delete by owner", async () => {
    state.tables.issues = [{ id: "i1", owner_id: A.id, book_id: "book-a", fingerprint: "f" }];
    const { PATCH } = await import("@/app/api/issues/[issueId]/route");
    const res = await PATCH(post({ status: "open" }, "PATCH"), ctx({ issueId: "i1" }));
    expect(res.status).toBe(200);
    expect(state.calls.find((c) => c.op === "delete")?.filters).toContainEqual(["owner_id", "user-a"]);
  });

  it("deleteBook on User B's book deletes no rows or files", async () => {
    const { deleteBook } = await import("@/app/app/actions");
    const form = new FormData();
    form.set("bookId", "book-b");
    form.set("confirm", "Secret Draft");
    await expect(deleteBook(form)).rejects.toThrow("REDIRECT:/app");
    expect(h.adminClients).toBe(0);
  });
});

describe("A book pointing at another user's manuscript version", () => {
  beforeEach(() => {
    state.user = A;
    state.tables.books = [{ id: "book-a", owner_id: A.id, current_version_id: "v-of-b", title: "Mine" }];
    state.tables.manuscript_versions = [{ id: "v-of-b", book_id: "book-b", owner_id: B.id }];
    state.tables.chapters = [{ id: "c1", version_id: "v-of-b", book_id: "book-b", owner_id: B.id, idx: 0, word_count: 500, content_hash: "h" }];
  });

  it.each(["analyze", "report"] as const)("POST %s reads no chapters and queues nothing", async (kind) => {
    const mod = kind === "analyze" ? await import("@/app/api/books/[bookId]/analyze/route") : await import("@/app/api/books/[bookId]/report/route");
    const res = await mod.POST(post(), ctx({ bookId: "book-a" }));
    expect(res.status).toBe(404);
    expect(state.calls.map((c) => c.target)).not.toContain("chapters");
    expect(writes()).toEqual([]);
  });
});
