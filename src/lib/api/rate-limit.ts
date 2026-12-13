/**
 * Rate limiting for Verse API routes.
 *
 * Design principles (from architecture review):
 * 1. Separate buckets per operation — activity in one category cannot exhaust another.
 * 2. In-memory store for development only; production requires a shared atomic store.
 * 3. Fail-closed for expensive AI operations; fail-open for standard operations.
 * 4. Rate limiting controls request frequency. Job concurrency and AI cost tracking
 *    are separate systems — this module does not duplicate them.
 *
 * Future extension points (not implemented in this stage):
 * - Token consumption tracking
 * - AI operation cost accounting
 * - Per-user usage budgets
 * - Cost-based throttling
 */

import { createClient } from "@supabase/supabase-js";
import { PostgresRateLimitStore } from "./postgres-rate-limit-store";

// ---------------------------------------------------------------------------
// Store interface
// ---------------------------------------------------------------------------

export interface RateLimitHitResult {
  /** Number of requests in the current window, including this one. */
  count: number;
  /** Unix timestamp (ms) when the current window resets. */
  resetAt: number;
}

/**
 * Pluggable storage backend for rate-limit counters.
 *
 * Implementations must be safe for concurrent callers — `hit()` must
 * atomically insert and count so that two simultaneous requests against the
 * same key cannot both observe a pre-increment count.
 *
 * The interface is intentionally narrow (hit-only) so it can later be extended
 * with cost-aware methods (e.g. `hitWithCost(key, windowMs, cost)`) without
 * breaking existing implementations.
 */
export interface RateLimitStore {
  hit(key: string, windowMs: number): Promise<RateLimitHitResult>;
}

// ---------------------------------------------------------------------------
// In-memory store (development & tests only)
// ---------------------------------------------------------------------------

/**
 * Simple sliding-window counter backed by an in-process Map.
 *
 * NOT suitable for production:
 * - State is lost on restart.
 * - Not shared across application instances.
 * - No advisory locks — relies on Node's single-threaded event loop for
 *   atomicity (safe within one process, not across processes).
 */
export class MemoryRateLimitStore implements RateLimitStore {
  private readonly hits = new Map<string, number[]>();

  async hit(key: string, windowMs: number): Promise<RateLimitHitResult> {
    const now = Date.now();
    const windowStart = now - windowMs;

    let timestamps = this.hits.get(key);
    if (!timestamps) {
      timestamps = [];
      this.hits.set(key, timestamps);
    }

    // Prune expired entries.
    const pruned = timestamps.filter((t) => t > windowStart);
    pruned.push(now);
    this.hits.set(key, pruned);

    return {
      count: pruned.length,
      resetAt: now + windowMs,
    };
  }

  /** Visible for testing — number of tracked keys. */
  get size(): number {
    return this.hits.size;
  }

  /** Visible for testing — reset all counters. */
  clear(): void {
    this.hits.clear();
  }
}

// ---------------------------------------------------------------------------
// Bucket definitions
// ---------------------------------------------------------------------------

export interface RateLimitBucket {
  /** Human-readable name, used in log messages and the rate-limit key. */
  name: string;
  /** Window duration in milliseconds. */
  windowMs: number;
  /** Maximum requests allowed within the window. */
  limit: number;
  /** Environment variable that overrides the default limit. */
  env: string;
  /**
   * What to do when the store is unavailable.
   * - "closed": reject the request (503). Used for expensive operations.
   * - "open": allow the request through with a logged warning.
   */
  failPolicy: "closed" | "open";
}

export const BUCKETS: Record<string, RateLimitBucket> = {
  ask: {
    name: "ask",
    windowMs: 60_000,
    limit: 10,
    env: "RATE_LIMIT_ASK",
    failPolicy: "open",
  },
  analyze: {
    name: "analyze",
    windowMs: 300_000,
    limit: 3,
    env: "RATE_LIMIT_ANALYZE",
    failPolicy: "closed",
  },
  report: {
    name: "report",
    windowMs: 300_000,
    limit: 3,
    env: "RATE_LIMIT_REPORT",
    failPolicy: "closed",
  },
  upload: {
    name: "upload",
    windowMs: 300_000,
    limit: 3,
    env: "RATE_LIMIT_UPLOAD",
    failPolicy: "closed",
  },
  billing: {
    name: "billing",
    windowMs: 60_000,
    limit: 10,
    env: "RATE_LIMIT_BILLING",
    failPolicy: "open",
  },
  issue: {
    name: "issue",
    windowMs: 60_000,
    limit: 30,
    env: "RATE_LIMIT_ISSUE",
    failPolicy: "open",
  },
  "free-check": {
    name: "free-check",
    windowMs: 86_400_000,
    limit: 2,
    env: "RATE_LIMIT_FREE_CHECK",
    failPolicy: "closed",
  },
} as const;

// ---------------------------------------------------------------------------
// Route → bucket mapping
// ---------------------------------------------------------------------------

// Patterns are tested in order; first match wins.
const ROUTE_PATTERNS: Array<{ pattern: RegExp; bucket: string }> = [
  { pattern: /^\/api\/books\/[^/]+\/ask$/, bucket: "ask" },
  { pattern: /^\/api\/books\/[^/]+\/analyze$/, bucket: "analyze" },
  { pattern: /^\/api\/books\/[^/]+\/report$/, bucket: "report" },
  { pattern: /^\/api\/books\/[^/]+\/manuscript$/, bucket: "upload" },
  { pattern: /^\/api\/billing\//, bucket: "billing" },
  { pattern: /^\/api\/issues\//, bucket: "issue" },
  { pattern: /^\/api\/free-check$/, bucket: "free-check" },
];

/**
 * Determine which rate-limit bucket a request path belongs to.
 * Returns `null` for paths that are not rate-limited (e.g. GET-only routes).
 */
export function resolveBucket(pathname: string): RateLimitBucket | null {
  for (const { pattern, bucket } of ROUTE_PATTERNS) {
    if (pattern.test(pathname)) {
      return BUCKETS[bucket] ?? null;
    }
  }
  return null;
}

/**
 * Read the effective limit for a bucket, checking for an environment
 * variable override first. Malformed overrides are ignored with a warning.
 */
export function effectiveLimit(bucket: RateLimitBucket): number {
  const override = process.env[bucket.env];
  if (override !== undefined) {
    const parsed = Number(override);
    if (Number.isFinite(parsed) && parsed > 0 && Number.isInteger(parsed)) {
      return parsed;
    }
    console.warn(
      `[rate-limit] Ignoring invalid ${bucket.env}="${override}". ` +
        `Expected a positive integer. Using default: ${bucket.limit}.`,
    );
  }
  return bucket.limit;
}

// ---------------------------------------------------------------------------
// Store resolution
// ---------------------------------------------------------------------------

let _store: RateLimitStore | null = null;

/**
 * Get or create the rate-limit store for the current environment.
 *
 * - Development: in-memory store (default).
 * - Production: requires `RATE_LIMIT_STORE=postgres` (or future `redis`).
 *   Throws if no shared store is configured.
 *
 * The PostgreSQL store implementation is prepared but not wired up until
 * the Supabase project is configured in a later milestone.
 */
export function getStore(): RateLimitStore {
  if (_store) return _store;

  const isProduction = process.env.NODE_ENV === "production";
  const storeType = process.env.RATE_LIMIT_STORE ?? (isProduction ? undefined : "memory");

  switch (storeType) {
    case "memory":
      if (isProduction) {
        throw new Error(
          "[rate-limit] In-memory rate-limit store is not allowed in production. " +
            "Set RATE_LIMIT_STORE=postgres (or redis) with the appropriate " +
            "connection configuration for a shared, atomic store.",
        );
      }
      _store = new MemoryRateLimitStore();
      return _store;

    case "postgres": {
      // PostgreSQL store uses the rate_limit_hit() RPC function from
      // migration 0004. Requires a configured Supabase service-role client.
      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

      if (!supabaseUrl || !serviceKey) {
        throw new Error(
          "[rate-limit] PostgreSQL rate-limit store requires " +
            "NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. " +
            "Configure your Supabase project to enable shared rate limiting.",
        );
      }

      // Validate IP_HASH_SALT strength in production.
      if (isProduction) {
        const salt = process.env.IP_HASH_SALT;
        if (!salt || salt.length < 32) {
          throw new Error(
            "[rate-limit] IP_HASH_SALT must be at least 32 characters in production. " +
              `Current length: ${salt?.length ?? 0}. ` +
              "Set a strong, random secret to prevent rainbow-table lookups.",
          );
        }
      }

      // Static imports are at the top of the file — use them directly.
      // The imports are only reached when RATE_LIMIT_STORE=postgres, so the
      // Supabase client is not instantiated for memory-store test runs.

      const client = createClient(supabaseUrl, serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      _store = new PostgresRateLimitStore(client);
      return _store;
    }

    case "redis":
      throw new Error(
        "[rate-limit] Redis rate-limit store is not yet implemented. " +
          "Use RATE_LIMIT_STORE=postgres or implement RedisRateLimitStore.",
      );

    default:
      if (isProduction) {
        throw new Error(
          "[rate-limit] Missing rate-limit store configuration in production. " +
            "Set RATE_LIMIT_STORE to 'postgres' (recommended) or 'redis'. " +
            "In-memory storage is only available in development.",
        );
      }
      _store = new MemoryRateLimitStore();
      return _store;
  }
}

/** Visible for testing — reset the cached store. */
export function resetStore(store?: RateLimitStore): void {
  _store = store ?? null;
}

// ---------------------------------------------------------------------------
// Core check
// ---------------------------------------------------------------------------

export interface RateLimitResult {
  /** Whether the request is allowed. */
  allowed: boolean;
  /** The matched bucket, or null if the route is not rate-limited. */
  bucket: RateLimitBucket | null;
  /** Current request count in the window (including this request). */
  count: number;
  /** Maximum requests allowed in the window. */
  limit: number;
  /** Seconds until the window resets. */
  retryAfterSeconds: number;
  /** Unix timestamp (seconds) when the window resets. */
  resetAtSeconds: number;
  /** True if the store was unavailable and the fail policy was applied. */
  storeError: boolean;
}

/**
 * Check and record a rate-limit hit for the given request.
 *
 * @param pathname - The request URL pathname (e.g. `/api/books/abc/ask`).
 * @param identifier - The rate-limit key identifier: a user ID for
 *   authenticated requests, or a hashed IP for unauthenticated ones.
 * @param method - HTTP method. GET/HEAD/OPTIONS are never rate-limited.
 */
export async function checkRateLimit(
  pathname: string,
  identifier: string,
  method: string,
): Promise<RateLimitResult> {
  // Read-only methods are never rate-limited.
  if (["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase())) {
    return { allowed: true, bucket: null, count: 0, limit: 0, retryAfterSeconds: 0, resetAtSeconds: 0, storeError: false };
  }

  const bucket = resolveBucket(pathname);
  if (!bucket) {
    return { allowed: true, bucket: null, count: 0, limit: 0, retryAfterSeconds: 0, resetAtSeconds: 0, storeError: false };
  }

  const limit = effectiveLimit(bucket);
  const key = `${identifier}:${bucket.name}`;

  let hitResult: RateLimitHitResult;
  try {
    const store = getStore();
    hitResult = await store.hit(key, bucket.windowMs);
  } catch (err) {
    console.error(`[rate-limit] Store error for ${bucket.name}:`, err);

    if (bucket.failPolicy === "closed") {
      return {
        allowed: false,
        bucket,
        count: 0,
        limit,
        retryAfterSeconds: 60,
        resetAtSeconds: Math.ceil(Date.now() / 1000) + 60,
        storeError: true,
      };
    }

    // Fail-open: allow through with a warning.
    console.warn(`[rate-limit] Failing open for ${bucket.name} — store unavailable.`);
    return { allowed: true, bucket, count: 0, limit, retryAfterSeconds: 0, resetAtSeconds: 0, storeError: true };
  }

  const allowed = hitResult.count <= limit;
  const resetAtSeconds = Math.ceil(hitResult.resetAt / 1000);
  const retryAfterSeconds = Math.max(0, Math.ceil((hitResult.resetAt - Date.now()) / 1000));

  return {
    allowed,
    bucket,
    count: hitResult.count,
    limit,
    retryAfterSeconds,
    resetAtSeconds,
    storeError: false,
  };
}
