import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  MemoryRateLimitStore,
  BUCKETS,
  resolveBucket,
  effectiveLimit,
  checkRateLimit,
  resetStore,
  getStore,
  type RateLimitStore,
} from "@/lib/api/rate-limit";

// ---------------------------------------------------------------------------
// MemoryRateLimitStore
// ---------------------------------------------------------------------------

describe("MemoryRateLimitStore", () => {
  let store: MemoryRateLimitStore;

  beforeEach(() => {
    store = new MemoryRateLimitStore();
  });

  it("counts a single hit", async () => {
    const result = await store.hit("user:1:ask", 60_000);
    expect(result.count).toBe(1);
    expect(result.resetAt).toBeGreaterThan(Date.now());
  });

  it("increments count on successive hits", async () => {
    await store.hit("user:1:ask", 60_000);
    await store.hit("user:1:ask", 60_000);
    const result = await store.hit("user:1:ask", 60_000);
    expect(result.count).toBe(3);
  });

  it("isolates different keys", async () => {
    await store.hit("user:1:ask", 60_000);
    await store.hit("user:1:ask", 60_000);
    const other = await store.hit("user:2:ask", 60_000);
    expect(other.count).toBe(1);
  });

  it("prunes expired entries", async () => {
    // Insert a hit, then advance time past the window.
    await store.hit("user:1:ask", 100);
    vi.useFakeTimers();
    vi.advanceTimersByTime(200);
    const result = await store.hit("user:1:ask", 100);
    expect(result.count).toBe(1); // The expired entry was pruned.
    vi.useRealTimers();
  });

  it("tracks size correctly", async () => {
    expect(store.size).toBe(0);
    await store.hit("a", 1000);
    await store.hit("b", 1000);
    expect(store.size).toBe(2);
  });

  it("clears all data", async () => {
    await store.hit("a", 1000);
    store.clear();
    expect(store.size).toBe(0);
    const result = await store.hit("a", 1000);
    expect(result.count).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Bucket isolation — resolveBucket
// ---------------------------------------------------------------------------

describe("resolveBucket", () => {
  it("maps /api/books/abc/ask to ask bucket", () => {
    expect(resolveBucket("/api/books/abc/ask")?.name).toBe("ask");
  });

  it("maps /api/books/abc/analyze to analyze bucket", () => {
    expect(resolveBucket("/api/books/abc/analyze")?.name).toBe("analyze");
  });

  it("maps /api/books/abc/report to report bucket", () => {
    expect(resolveBucket("/api/books/abc/report")?.name).toBe("report");
  });

  it("maps /api/books/abc/manuscript to upload bucket", () => {
    expect(resolveBucket("/api/books/abc/manuscript")?.name).toBe("upload");
  });

  it("maps /api/billing/checkout to billing bucket", () => {
    expect(resolveBucket("/api/billing/checkout")?.name).toBe("billing");
  });

  it("maps /api/billing/portal to billing bucket", () => {
    expect(resolveBucket("/api/billing/portal")?.name).toBe("billing");
  });

  it("maps /api/issues/xyz to issue bucket", () => {
    expect(resolveBucket("/api/issues/xyz")?.name).toBe("issue");
  });

  it("maps /api/free-check to free-check bucket", () => {
    expect(resolveBucket("/api/free-check")?.name).toBe("free-check");
  });

  it("returns null for /api/runs/abc (read-only)", () => {
    expect(resolveBucket("/api/runs/abc")).toBeNull();
  });

  it("returns null for unrecognized API paths", () => {
    expect(resolveBucket("/api/unknown")).toBeNull();
  });

  it("returns null for non-API paths", () => {
    expect(resolveBucket("/app/dashboard")).toBeNull();
  });

  it("does not confuse /api/free-check with /api/free-check-admin", () => {
    // /api/free-check-admin is a different route — no bucket.
    expect(resolveBucket("/api/free-check-admin")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// effectiveLimit with env overrides
// ---------------------------------------------------------------------------

describe("effectiveLimit", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns the default limit when no env override", () => {
    expect(effectiveLimit(BUCKETS.ask)).toBe(10);
  });

  it("applies a valid env override", () => {
    vi.stubEnv("RATE_LIMIT_ASK", "20");
    expect(effectiveLimit(BUCKETS.ask)).toBe(20);
  });

  it("ignores a negative override", () => {
    vi.stubEnv("RATE_LIMIT_ASK", "-5");
    expect(effectiveLimit(BUCKETS.ask)).toBe(10);
  });

  it("ignores a non-integer override", () => {
    vi.stubEnv("RATE_LIMIT_ASK", "3.5");
    expect(effectiveLimit(BUCKETS.ask)).toBe(10);
  });

  it("ignores a non-numeric override", () => {
    vi.stubEnv("RATE_LIMIT_ASK", "abc");
    expect(effectiveLimit(BUCKETS.ask)).toBe(10);
  });

  it("ignores zero", () => {
    vi.stubEnv("RATE_LIMIT_ASK", "0");
    expect(effectiveLimit(BUCKETS.ask)).toBe(10);
  });
});

// ---------------------------------------------------------------------------
// checkRateLimit — integration
// ---------------------------------------------------------------------------

describe("checkRateLimit", () => {
  let store: MemoryRateLimitStore;

  beforeEach(() => {
    store = new MemoryRateLimitStore();
    resetStore(store);
  });

  afterEach(() => {
    resetStore();
    vi.unstubAllEnvs();
  });

  it("allows GET requests without rate limiting", async () => {
    const result = await checkRateLimit("/api/books/abc/ask", "user:1", "GET");
    expect(result.allowed).toBe(true);
    expect(result.bucket).toBeNull();
  });

  it("allows HEAD requests without rate limiting", async () => {
    const result = await checkRateLimit("/api/books/abc/ask", "user:1", "HEAD");
    expect(result.allowed).toBe(true);
  });

  it("allows OPTIONS requests without rate limiting", async () => {
    const result = await checkRateLimit("/api/books/abc/ask", "user:1", "OPTIONS");
    expect(result.allowed).toBe(true);
  });

  it("allows requests within the limit", async () => {
    for (let i = 0; i < 10; i++) {
      const result = await checkRateLimit("/api/books/abc/ask", "user:1", "POST");
      expect(result.allowed).toBe(true);
      expect(result.count).toBe(i + 1);
    }
  });

  it("blocks requests exceeding the limit", async () => {
    for (let i = 0; i < 10; i++) {
      await checkRateLimit("/api/books/abc/ask", "user:1", "POST");
    }
    const result = await checkRateLimit("/api/books/abc/ask", "user:1", "POST");
    expect(result.allowed).toBe(false);
    expect(result.count).toBe(11);
    expect(result.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("isolates buckets — ask limit does not affect analyze", async () => {
    // Exhaust the ask bucket (10 req).
    for (let i = 0; i < 11; i++) {
      await checkRateLimit("/api/books/abc/ask", "user:1", "POST");
    }

    // Analyze bucket should still be open.
    const result = await checkRateLimit("/api/books/abc/analyze", "user:1", "POST");
    expect(result.allowed).toBe(true);
    expect(result.count).toBe(1);
  });

  it("isolates users — user 1 limit does not affect user 2", async () => {
    for (let i = 0; i < 11; i++) {
      await checkRateLimit("/api/books/abc/ask", "user:1", "POST");
    }

    const result = await checkRateLimit("/api/books/abc/ask", "user:2", "POST");
    expect(result.allowed).toBe(true);
    expect(result.count).toBe(1);
  });

  it("allows requests to unrecognized paths", async () => {
    const result = await checkRateLimit("/api/unknown", "user:1", "POST");
    expect(result.allowed).toBe(true);
    expect(result.bucket).toBeNull();
  });

  it("returns correct rate-limit headers info", async () => {
    const result = await checkRateLimit("/api/books/abc/ask", "user:1", "POST");
    expect(result.limit).toBe(10);
    expect(result.count).toBe(1);
    expect(result.resetAtSeconds).toBeGreaterThan(0);
  });

  it("respects env variable overrides", async () => {
    vi.stubEnv("RATE_LIMIT_ASK", "2");
    await checkRateLimit("/api/books/abc/ask", "user:1", "POST");
    await checkRateLimit("/api/books/abc/ask", "user:1", "POST");
    const result = await checkRateLimit("/api/books/abc/ask", "user:1", "POST");
    expect(result.allowed).toBe(false);
    expect(result.limit).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Failure policy
// ---------------------------------------------------------------------------

describe("checkRateLimit — failure policy", () => {
  afterEach(() => {
    resetStore();
  });

  const failingStore: RateLimitStore = {
    hit: async () => {
      throw new Error("Store unavailable");
    },
  };

  it("fails open for standard operations (ask)", async () => {
    resetStore(failingStore);
    const result = await checkRateLimit("/api/books/abc/ask", "user:1", "POST");
    expect(result.allowed).toBe(true);
    expect(result.storeError).toBe(true);
  });

  it("fails open for billing", async () => {
    resetStore(failingStore);
    const result = await checkRateLimit("/api/billing/checkout", "user:1", "POST");
    expect(result.allowed).toBe(true);
    expect(result.storeError).toBe(true);
  });

  it("fails open for issue updates", async () => {
    resetStore(failingStore);
    const result = await checkRateLimit("/api/issues/abc", "user:1", "PATCH");
    expect(result.allowed).toBe(true);
    expect(result.storeError).toBe(true);
  });

  it("fails closed for analyze (expensive AI)", async () => {
    resetStore(failingStore);
    const result = await checkRateLimit("/api/books/abc/analyze", "user:1", "POST");
    expect(result.allowed).toBe(false);
    expect(result.storeError).toBe(true);
  });

  it("fails closed for report (expensive AI)", async () => {
    resetStore(failingStore);
    const result = await checkRateLimit("/api/books/abc/report", "user:1", "POST");
    expect(result.allowed).toBe(false);
    expect(result.storeError).toBe(true);
  });

  it("fails closed for upload (expensive)", async () => {
    resetStore(failingStore);
    const result = await checkRateLimit("/api/books/abc/manuscript", "user:1", "POST");
    expect(result.allowed).toBe(false);
    expect(result.storeError).toBe(true);
  });

  it("fails closed for free-check (unauthenticated)", async () => {
    resetStore(failingStore);
    const result = await checkRateLimit("/api/free-check", "ip:hash", "POST");
    expect(result.allowed).toBe(false);
    expect(result.storeError).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Concurrent requests
// ---------------------------------------------------------------------------

describe("checkRateLimit — concurrency", () => {
  let store: MemoryRateLimitStore;

  beforeEach(() => {
    store = new MemoryRateLimitStore();
    resetStore(store);
  });

  afterEach(() => {
    resetStore();
  });

  it("correctly counts simultaneous requests", async () => {
    // Fire 10 requests simultaneously.
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        checkRateLimit("/api/books/abc/ask", "user:1", "POST"),
      ),
    );

    // Each should have a unique count from 1 to 10.
    const counts = results.map((r) => r.count).sort((a, b) => a - b);
    expect(counts).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(results.every((r) => r.allowed)).toBe(true);

    // The 11th should be blocked.
    const blocked = await checkRateLimit("/api/books/abc/ask", "user:1", "POST");
    expect(blocked.allowed).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Free-check bucket enforcement regression
// ---------------------------------------------------------------------------

describe("checkRateLimit — free-check bucket enforcement", () => {
  let store: MemoryRateLimitStore;

  beforeEach(() => {
    store = new MemoryRateLimitStore();
    resetStore(store);
  });

  afterEach(() => {
    resetStore();
  });

  it("resolves /api/free-check to the free-check bucket", () => {
    const bucket = resolveBucket("/api/free-check");
    expect(bucket).not.toBeNull();
    expect(bucket!.name).toBe("free-check");
    expect(bucket!.failPolicy).toBe("closed");
  });

  it("enforces the free-check bucket limit (2 per 24h)", async () => {
    // The free-check bucket has a limit of 2 per 24 hours.
    const r1 = await checkRateLimit("/api/free-check", "ip:hash123", "POST");
    expect(r1.allowed).toBe(true);
    expect(r1.count).toBe(1);
    expect(r1.limit).toBe(2);

    const r2 = await checkRateLimit("/api/free-check", "ip:hash123", "POST");
    expect(r2.allowed).toBe(true);
    expect(r2.count).toBe(2);

    // Third request should be blocked.
    const r3 = await checkRateLimit("/api/free-check", "ip:hash123", "POST");
    expect(r3.allowed).toBe(false);
    expect(r3.count).toBe(3);
    expect(r3.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("isolates free-check from other buckets", async () => {
    // Exhaust free-check for one IP.
    await checkRateLimit("/api/free-check", "ip:hash123", "POST");
    await checkRateLimit("/api/free-check", "ip:hash123", "POST");
    const blocked = await checkRateLimit("/api/free-check", "ip:hash123", "POST");
    expect(blocked.allowed).toBe(false);

    // Other buckets for the same identifier should be unaffected.
    const ask = await checkRateLimit("/api/books/abc/ask", "ip:hash123", "POST");
    expect(ask.allowed).toBe(true);
  });

  it("isolates different IPs in the free-check bucket", async () => {
    // Exhaust for ip:hash1.
    await checkRateLimit("/api/free-check", "ip:hash1", "POST");
    await checkRateLimit("/api/free-check", "ip:hash1", "POST");
    const blocked = await checkRateLimit("/api/free-check", "ip:hash1", "POST");
    expect(blocked.allowed).toBe(false);

    // ip:hash2 should still be allowed.
    const r = await checkRateLimit("/api/free-check", "ip:hash2", "POST");
    expect(r.allowed).toBe(true);
  });

  it("returns rate-limit headers info for free-check", async () => {
    const result = await checkRateLimit("/api/free-check", "ip:hash123", "POST");
    expect(result.bucket).not.toBeNull();
    expect(result.bucket!.name).toBe("free-check");
    expect(result.limit).toBe(2);
    expect(result.resetAtSeconds).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Store resolution
// ---------------------------------------------------------------------------

describe("getStore", () => {
  afterEach(() => {
    resetStore();
    vi.unstubAllEnvs();
  });

  it("returns MemoryRateLimitStore in development by default", () => {
    vi.stubEnv("NODE_ENV", "development");
    resetStore();
    const store = getStore();
    expect(store).toBeInstanceOf(MemoryRateLimitStore);
  });

  it("throws in production with no store configured", () => {
    vi.stubEnv("NODE_ENV", "production");
    resetStore();
    expect(() => getStore()).toThrow("Missing rate-limit store configuration");
  });

  it("throws in production with RATE_LIMIT_STORE=memory", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RATE_LIMIT_STORE", "memory");
    resetStore();
    expect(() => getStore()).toThrow("not allowed in production");
  });

  it("throws for postgres store without Supabase config", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("RATE_LIMIT_STORE", "postgres");
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    resetStore();
    expect(() => getStore()).toThrow("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
  });

  it("throws for redis store (not yet implemented)", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("RATE_LIMIT_STORE", "redis");
    resetStore();
    expect(() => getStore()).toThrow("not yet implemented");
  });
});
