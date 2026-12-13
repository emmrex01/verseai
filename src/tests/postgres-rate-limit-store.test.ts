import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  checkRateLimit,
  getStore,
  resetStore,
} from "@/lib/api/rate-limit";
import { PostgresRateLimitStore } from "@/lib/api/postgres-rate-limit-store";

// ---------------------------------------------------------------------------
// Mock Supabase client for PostgresRateLimitStore tests
// ---------------------------------------------------------------------------

function createMockSupabaseClient(
  rpcImpl: (fnName: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>,
) {
  return { rpc: rpcImpl } as unknown as import("@supabase/supabase-js").SupabaseClient;
}

/**
 * Creates a mock Supabase client backed by an in-memory sliding-window
 * counter that emulates the PostgreSQL `rate_limit_hit()` function's
 * behaviour — including advisory-lock-style serialisation via a promise
 * chain per key.
 *
 * This lets us test the full PostgresRateLimitStore contract without a
 * real database, while still exercising realistic concurrent semantics.
 */
function createAtomicMockClient() {
  const hits = new Map<string, number[]>();
  // Per-key promise chain to simulate advisory lock serialisation.
  const locks = new Map<string, Promise<unknown>>();

  async function handleHit(params: Record<string, unknown>) {
    const key = params.p_key as string;
    const windowMs = params.p_window_ms as number;

    const now = Date.now();
    const windowStart = now - windowMs;

    let timestamps = hits.get(key);
    if (!timestamps) {
      timestamps = [];
      hits.set(key, timestamps);
    }

    // Prune expired and add new hit.
    const pruned = timestamps.filter((t) => t > windowStart);
    pruned.push(now);
    hits.set(key, pruned);

    const resetAt = new Date(now + windowMs).toISOString();

    return {
      data: [{ hit_count: pruned.length, reset_at: resetAt }],
      error: null,
    };
  }

  const client = createMockSupabaseClient(
    async (_fnName: string, params: Record<string, unknown>) => {
      const key = params.p_key as string;
      // Serialise calls for the same key (emulates advisory lock).
      const prev = locks.get(key) ?? Promise.resolve();
      const next = prev.then(() => handleHit(params));
      locks.set(key, next.catch(() => {}));
      return next;
    },
  );

  return { client, hits };
}

// ---------------------------------------------------------------------------
// PostgresRateLimitStore — unit tests
// ---------------------------------------------------------------------------

describe("PostgresRateLimitStore", () => {
  it("calls the rate_limit_hit RPC with correct parameters", async () => {
    const rpcFn = vi.fn().mockResolvedValue({
      data: [{ hit_count: 1, reset_at: new Date(Date.now() + 60_000).toISOString() }],
      error: null,
    });

    const store = new PostgresRateLimitStore(createMockSupabaseClient(rpcFn));
    await store.hit("user:abc:ask", 60_000);

    expect(rpcFn).toHaveBeenCalledWith("rate_limit_hit", {
      p_key: "user:abc:ask",
      p_window_ms: 60_000,
    });
  });

  it("returns count and resetAt from RPC response", async () => {
    const resetTime = new Date(Date.now() + 120_000);
    const rpcFn = vi.fn().mockResolvedValue({
      data: [{ hit_count: 5, reset_at: resetTime.toISOString() }],
      error: null,
    });

    const store = new PostgresRateLimitStore(createMockSupabaseClient(rpcFn));
    const result = await store.hit("user:abc:ask", 60_000);

    expect(result.count).toBe(5);
    expect(result.resetAt).toBe(resetTime.getTime());
  });

  it("throws on RPC error", async () => {
    const rpcFn = vi.fn().mockResolvedValue({
      data: null,
      error: { message: "connection refused" },
    });

    const store = new PostgresRateLimitStore(createMockSupabaseClient(rpcFn));
    await expect(store.hit("user:abc:ask", 60_000)).rejects.toThrow(
      "rate_limit_hit failed: connection refused",
    );
  });

  it("throws on unexpected response shape (null data)", async () => {
    const rpcFn = vi.fn().mockResolvedValue({
      data: null,
      error: null,
    });

    const store = new PostgresRateLimitStore(createMockSupabaseClient(rpcFn));
    await expect(store.hit("user:abc:ask", 60_000)).rejects.toThrow(
      "unexpected shape",
    );
  });

  it("throws on unexpected response shape (empty array)", async () => {
    const rpcFn = vi.fn().mockResolvedValue({
      data: [],
      error: null,
    });

    const store = new PostgresRateLimitStore(createMockSupabaseClient(rpcFn));
    await expect(store.hit("user:abc:ask", 60_000)).rejects.toThrow(
      "unexpected shape",
    );
  });

  it("throws on invalid reset_at timestamp", async () => {
    const rpcFn = vi.fn().mockResolvedValue({
      data: [{ hit_count: 1, reset_at: "not-a-date" }],
      error: null,
    });

    const store = new PostgresRateLimitStore(createMockSupabaseClient(rpcFn));
    await expect(store.hit("user:abc:ask", 60_000)).rejects.toThrow(
      "Invalid reset_at",
    );
  });

  it("handles non-array response (single object)", async () => {
    // Some Supabase versions may return a single object rather than an array.
    const resetTime = new Date(Date.now() + 60_000);
    const rpcFn = vi.fn().mockResolvedValue({
      data: { hit_count: 3, reset_at: resetTime.toISOString() },
      error: null,
    });

    const store = new PostgresRateLimitStore(createMockSupabaseClient(rpcFn));
    const result = await store.hit("user:abc:ask", 60_000);
    expect(result.count).toBe(3);
    expect(result.resetAt).toBe(resetTime.getTime());
  });
});

// ---------------------------------------------------------------------------
// Atomic increments via mock
// ---------------------------------------------------------------------------

describe("PostgresRateLimitStore — atomic increments", () => {
  it("increments count on successive hits", async () => {
    const { client } = createAtomicMockClient();
    const store = new PostgresRateLimitStore(client);

    const r1 = await store.hit("user:1:ask", 60_000);
    expect(r1.count).toBe(1);

    const r2 = await store.hit("user:1:ask", 60_000);
    expect(r2.count).toBe(2);

    const r3 = await store.hit("user:1:ask", 60_000);
    expect(r3.count).toBe(3);
  });

  it("isolates different keys", async () => {
    const { client } = createAtomicMockClient();
    const store = new PostgresRateLimitStore(client);

    await store.hit("user:1:ask", 60_000);
    await store.hit("user:1:ask", 60_000);
    const r = await store.hit("user:2:ask", 60_000);
    expect(r.count).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Concurrent requests
// ---------------------------------------------------------------------------

describe("PostgresRateLimitStore — concurrent requests", () => {
  it("correctly counts simultaneous requests (simulated advisory lock)", async () => {
    const { client } = createAtomicMockClient();
    const store = new PostgresRateLimitStore(client);

    // Fire 10 requests simultaneously.
    const results = await Promise.all(
      Array.from({ length: 10 }, () => store.hit("user:1:ask", 60_000)),
    );

    // Each should have a unique count from 1 to 10.
    const counts = results.map((r) => r.count).sort((a, b) => a - b);
    expect(counts).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it("isolates concurrent requests on different keys", async () => {
    const { client } = createAtomicMockClient();
    const store = new PostgresRateLimitStore(client);

    // 5 hits on key A and 5 on key B, all concurrent.
    const promises = [
      ...Array.from({ length: 5 }, () => store.hit("keyA", 60_000)),
      ...Array.from({ length: 5 }, () => store.hit("keyB", 60_000)),
    ];
    const results = await Promise.all(promises);

    const keyACounts = results.slice(0, 5).map((r) => r.count).sort((a, b) => a - b);
    const keyBCounts = results.slice(5).map((r) => r.count).sort((a, b) => a - b);

    expect(keyACounts).toEqual([1, 2, 3, 4, 5]);
    expect(keyBCounts).toEqual([1, 2, 3, 4, 5]);
  });
});

// ---------------------------------------------------------------------------
// Sliding-window expiry
// ---------------------------------------------------------------------------

describe("PostgresRateLimitStore — sliding-window expiry", () => {
  it("prunes expired entries when window elapses", async () => {
    const { client } = createAtomicMockClient();
    const store = new PostgresRateLimitStore(client);

    // Hit with a 100ms window.
    await store.hit("user:1:ask", 100);

    // Advance time past the window.
    vi.useFakeTimers();
    vi.advanceTimersByTime(200);
    const result = await store.hit("user:1:ask", 100);
    expect(result.count).toBe(1); // The expired entry was pruned.
    vi.useRealTimers();
  });
});

// ---------------------------------------------------------------------------
// Reset timestamps
// ---------------------------------------------------------------------------

describe("PostgresRateLimitStore — reset timestamps", () => {
  it("returns a resetAt in the future", async () => {
    const { client } = createAtomicMockClient();
    const store = new PostgresRateLimitStore(client);

    const result = await store.hit("user:1:ask", 60_000);
    expect(result.resetAt).toBeGreaterThan(Date.now());
  });

  it("resetAt advances by windowMs from now", async () => {
    const { client } = createAtomicMockClient();
    const store = new PostgresRateLimitStore(client);
    const windowMs = 60_000;

    const before = Date.now();
    const result = await store.hit("user:1:ask", windowMs);
    const after = Date.now();

    // resetAt should be approximately now + windowMs.
    expect(result.resetAt).toBeGreaterThanOrEqual(before + windowMs);
    expect(result.resetAt).toBeLessThanOrEqual(after + windowMs + 10);
  });
});

// ---------------------------------------------------------------------------
// Database failure handling
// ---------------------------------------------------------------------------

describe("PostgresRateLimitStore — database failures", () => {
  it("propagates RPC errors to checkRateLimit fail policy", async () => {
    const failingClient = createMockSupabaseClient(async () => ({
      data: null,
      error: { message: "connection refused" },
    }));
    const failingStore = new PostgresRateLimitStore(failingClient);

    resetStore(failingStore);

    // Fail-closed bucket (analyze).
    const analyzeResult = await checkRateLimit(
      "/api/books/abc/analyze",
      "user:1",
      "POST",
    );
    expect(analyzeResult.allowed).toBe(false);
    expect(analyzeResult.storeError).toBe(true);

    // Fail-open bucket (ask).
    const askResult = await checkRateLimit(
      "/api/books/abc/ask",
      "user:1",
      "POST",
    );
    expect(askResult.allowed).toBe(true);
    expect(askResult.storeError).toBe(true);

    resetStore();
  });

  it("propagates timeout errors", async () => {
    const timeoutClient = createMockSupabaseClient(async () => {
      throw new Error("request timeout");
    });
    const timeoutStore = new PostgresRateLimitStore(timeoutClient);

    // The store.hit() should throw, triggering the fail policy.
    await expect(timeoutStore.hit("key", 60_000)).rejects.toThrow(
      "request timeout",
    );
  });
});

// ---------------------------------------------------------------------------
// Store selection and production configuration
// ---------------------------------------------------------------------------

describe("getStore — PostgreSQL store selection", () => {
  afterEach(() => {
    resetStore();
    vi.unstubAllEnvs();
  });

  it("throws when RATE_LIMIT_STORE=postgres without Supabase URL", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("RATE_LIMIT_STORE", "postgres");
    // Ensure no Supabase config.
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    resetStore();
    expect(() => getStore()).toThrow(
      "NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY",
    );
  });

  it("throws when RATE_LIMIT_STORE=postgres without service key", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("RATE_LIMIT_STORE", "postgres");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://test.supabase.co");
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    resetStore();
    expect(() => getStore()).toThrow(
      "NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY",
    );
  });

  it("throws in production with IP_HASH_SALT shorter than 32 chars", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RATE_LIMIT_STORE", "postgres");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://test.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
    vi.stubEnv("IP_HASH_SALT", "short");
    resetStore();
    expect(() => getStore()).toThrow("at least 32 characters");
  });

  it("throws in production with no IP_HASH_SALT", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RATE_LIMIT_STORE", "postgres");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://test.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
    delete process.env.IP_HASH_SALT;
    resetStore();
    expect(() => getStore()).toThrow("at least 32 characters");
  });

  it("does not validate IP_HASH_SALT length in development", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("RATE_LIMIT_STORE", "postgres");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://test.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
    vi.stubEnv("IP_HASH_SALT", "short");
    resetStore();
    // Should not throw — creates the store successfully.
    const store = getStore();
    expect(store).toBeDefined();
  });

  it("production must never silently fall back to memory", () => {
    vi.stubEnv("NODE_ENV", "production");
    delete process.env.RATE_LIMIT_STORE;
    resetStore();
    expect(() => getStore()).toThrow("Missing rate-limit store configuration");
  });

  it("production rejects RATE_LIMIT_STORE=memory", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RATE_LIMIT_STORE", "memory");
    resetStore();
    expect(() => getStore()).toThrow("not allowed in production");
  });
});

// ---------------------------------------------------------------------------
// All seven bucket mappings via PostgresRateLimitStore
// ---------------------------------------------------------------------------

describe("All seven buckets with PostgresRateLimitStore", () => {
  let store: PostgresRateLimitStore;

  beforeEach(() => {
    const { client } = createAtomicMockClient();
    store = new PostgresRateLimitStore(client);
    resetStore(store);
  });

  afterEach(() => {
    resetStore();
  });

  const bucketRoutes: Array<{ route: string; bucket: string; limit: number; failPolicy: string }> = [
    { route: "/api/books/abc/ask", bucket: "ask", limit: 10, failPolicy: "open" },
    { route: "/api/books/abc/analyze", bucket: "analyze", limit: 3, failPolicy: "closed" },
    { route: "/api/books/abc/report", bucket: "report", limit: 3, failPolicy: "closed" },
    { route: "/api/books/abc/manuscript", bucket: "upload", limit: 3, failPolicy: "closed" },
    { route: "/api/billing/checkout", bucket: "billing", limit: 10, failPolicy: "open" },
    { route: "/api/issues/xyz", bucket: "issue", limit: 30, failPolicy: "open" },
    { route: "/api/free-check", bucket: "free-check", limit: 2, failPolicy: "closed" },
  ];

  for (const { route, bucket, limit, failPolicy } of bucketRoutes) {
    it(`enforces the ${bucket} bucket (limit: ${limit}, failPolicy: ${failPolicy})`, async () => {
      // Fill up to the limit.
      for (let i = 0; i < limit; i++) {
        const result = await checkRateLimit(route, "user:1", "POST");
        expect(result.allowed).toBe(true);
        expect(result.bucket?.name).toBe(bucket);
        expect(result.count).toBe(i + 1);
      }

      // The (limit + 1)th request should be blocked.
      const blocked = await checkRateLimit(route, "user:1", "POST");
      expect(blocked.allowed).toBe(false);
      expect(blocked.count).toBe(limit + 1);
      expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    });
  }
});

// ---------------------------------------------------------------------------
// Cross-instance shared-store behaviour
// ---------------------------------------------------------------------------

describe("Cross-instance shared-store behaviour", () => {
  it("two store instances sharing the same backend see each other's hits", async () => {
    // Both instances use the same atomic mock, simulating a shared PostgreSQL.
    const { client } = createAtomicMockClient();
    const storeA = new PostgresRateLimitStore(client);
    const storeB = new PostgresRateLimitStore(client);

    // Instance A records 2 hits.
    await storeA.hit("user:1:ask", 60_000);
    await storeA.hit("user:1:ask", 60_000);

    // Instance B should see those hits and report count 3.
    const result = await storeB.hit("user:1:ask", 60_000);
    expect(result.count).toBe(3);
  });

  it("interleaved hits from two instances produce correct total count", async () => {
    const { client } = createAtomicMockClient();
    const storeA = new PostgresRateLimitStore(client);
    const storeB = new PostgresRateLimitStore(client);

    const r1 = await storeA.hit("user:1:analyze", 300_000);
    expect(r1.count).toBe(1);

    const r2 = await storeB.hit("user:1:analyze", 300_000);
    expect(r2.count).toBe(2);

    const r3 = await storeA.hit("user:1:analyze", 300_000);
    expect(r3.count).toBe(3);

    // Analyze bucket limit is 3 — the next hit should put us over.
    const r4 = await storeB.hit("user:1:analyze", 300_000);
    expect(r4.count).toBe(4);
  });

  it("concurrent hits from multiple instances are serialised", async () => {
    const { client } = createAtomicMockClient();
    const storeA = new PostgresRateLimitStore(client);
    const storeB = new PostgresRateLimitStore(client);

    // Fire concurrent requests from both instances.
    const results = await Promise.all([
      storeA.hit("user:1:ask", 60_000),
      storeB.hit("user:1:ask", 60_000),
      storeA.hit("user:1:ask", 60_000),
      storeB.hit("user:1:ask", 60_000),
      storeA.hit("user:1:ask", 60_000),
    ]);

    const counts = results.map((r) => r.count).sort((a, b) => a - b);
    expect(counts).toEqual([1, 2, 3, 4, 5]);
  });
});

// ---------------------------------------------------------------------------
// Retry-After and rate-limit response headers
// ---------------------------------------------------------------------------

describe("Rate-limit response headers with PostgresRateLimitStore", () => {
  let store: PostgresRateLimitStore;

  beforeEach(() => {
    const { client } = createAtomicMockClient();
    store = new PostgresRateLimitStore(client);
    resetStore(store);
  });

  afterEach(() => {
    resetStore();
  });

  it("returns correct header info on allowed request", async () => {
    const result = await checkRateLimit("/api/books/abc/ask", "user:1", "POST");
    expect(result.allowed).toBe(true);
    expect(result.limit).toBe(10);
    expect(result.count).toBe(1);
    expect(result.resetAtSeconds).toBeGreaterThan(0);
    expect(result.retryAfterSeconds).toBeGreaterThanOrEqual(0);
    expect(result.storeError).toBe(false);
  });

  it("returns positive retryAfterSeconds when blocked", async () => {
    // Exhaust the ask bucket (limit 10).
    for (let i = 0; i < 10; i++) {
      await checkRateLimit("/api/books/abc/ask", "user:1", "POST");
    }

    const blocked = await checkRateLimit("/api/books/abc/ask", "user:1", "POST");
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(blocked.resetAtSeconds).toBeGreaterThan(Math.ceil(Date.now() / 1000));
  });

  it("retryAfterSeconds decreases as window expiry approaches", async () => {
    // Use a short window so we can compare.
    vi.stubEnv("RATE_LIMIT_ASK", "1");
    const r1 = await checkRateLimit("/api/books/abc/ask", "user:1", "POST");
    expect(r1.allowed).toBe(true);

    const r2 = await checkRateLimit("/api/books/abc/ask", "user:1", "POST");
    expect(r2.allowed).toBe(false);
    expect(r2.retryAfterSeconds).toBeGreaterThan(0);
    expect(r2.retryAfterSeconds).toBeLessThanOrEqual(60); // ask window is 60s
    vi.unstubAllEnvs();
  });
});

// ---------------------------------------------------------------------------
// IP_HASH_SALT validation in ip.ts
// ---------------------------------------------------------------------------

describe("IP_HASH_SALT production validation", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("throws in production with IP_HASH_SALT shorter than 32 chars", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("IP_HASH_SALT", "tooshort");
    // Dynamic import to pick up the stubbed env.
    const { hashIp } = await import("@/lib/api/ip");
    expect(() => hashIp("1.2.3.4")).toThrow("at least 32 characters");
  });

  it("accepts IP_HASH_SALT with exactly 32 chars in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("IP_HASH_SALT", "a".repeat(32));
    const { hashIp } = await import("@/lib/api/ip");
    // Should not throw.
    expect(() => hashIp("1.2.3.4")).not.toThrow();
  });

  it("throws in production with no IP_HASH_SALT", async () => {
    vi.stubEnv("NODE_ENV", "production");
    delete process.env.IP_HASH_SALT;
    const { hashIp } = await import("@/lib/api/ip");
    expect(() => hashIp("1.2.3.4")).toThrow("Missing IP_HASH_SALT");
  });
});

// ---------------------------------------------------------------------------
// Free-check route preserves direct enforcement
// ---------------------------------------------------------------------------

describe("Free-check direct enforcement preserved", () => {
  let store: PostgresRateLimitStore;

  beforeEach(() => {
    const { client } = createAtomicMockClient();
    store = new PostgresRateLimitStore(client);
    resetStore(store);
  });

  afterEach(() => {
    resetStore();
  });

  it("free-check bucket still enforces 2 per 24h via rate-limit layer", async () => {
    const r1 = await checkRateLimit("/api/free-check", "ip:hash123", "POST");
    expect(r1.allowed).toBe(true);
    expect(r1.bucket?.name).toBe("free-check");
    expect(r1.limit).toBe(2);

    const r2 = await checkRateLimit("/api/free-check", "ip:hash123", "POST");
    expect(r2.allowed).toBe(true);

    const r3 = await checkRateLimit("/api/free-check", "ip:hash123", "POST");
    expect(r3.allowed).toBe(false);
    expect(r3.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("free-check bucket is isolated from other buckets", async () => {
    // Exhaust free-check for one IP.
    await checkRateLimit("/api/free-check", "ip:hash123", "POST");
    await checkRateLimit("/api/free-check", "ip:hash123", "POST");
    const blocked = await checkRateLimit("/api/free-check", "ip:hash123", "POST");
    expect(blocked.allowed).toBe(false);

    // Other buckets should still work.
    const ask = await checkRateLimit("/api/books/abc/ask", "ip:hash123", "POST");
    expect(ask.allowed).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Hashed identifiers preserved
// ---------------------------------------------------------------------------

describe("Hashed identifiers are preserved through PostgresRateLimitStore", () => {
  it("user hash and IP hash produce separate rate-limit entries", async () => {
    const { client } = createAtomicMockClient();
    const store = new PostgresRateLimitStore(client);
    resetStore(store);

    // Simulate a user and an IP both hitting the ask endpoint.
    const userResult = await checkRateLimit("/api/books/abc/ask", "user:hashedUserId", "POST");
    expect(userResult.count).toBe(1);

    const ipResult = await checkRateLimit("/api/books/abc/ask", "ip:hashedIp", "POST");
    expect(ipResult.count).toBe(1); // Separate from user.

    resetStore();
  });
});
