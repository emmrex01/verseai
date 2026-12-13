/**
 * PostgreSQL-backed rate-limit store.
 *
 * Uses the `rate_limit_hit()` RPC function defined in migration 0004.
 * Calls go through the Supabase service-role client so the function can
 * acquire advisory locks and write to the `rate_limit_hits` table (which
 * has RLS enabled with no policies — only the service role can access it).
 *
 * Atomicity: `rate_limit_hit()` uses `pg_advisory_xact_lock` keyed by
 * `hashtext(p_key)`. Two concurrent requests for the same key are
 * serialised at the database level, so counts are always accurate even
 * across multiple application instances.
 *
 * This module is intentionally thin. It converts between the TypeScript
 * `RateLimitStore` interface and the PostgreSQL RPC call. All logic —
 * sliding-window counting, advisory locking, cleanup — lives in the
 * database function.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { RateLimitStore, RateLimitHitResult } from "./rate-limit";

// ---------------------------------------------------------------------------
// Store implementation
// ---------------------------------------------------------------------------

export class PostgresRateLimitStore implements RateLimitStore {
  private readonly client: SupabaseClient;

  constructor(client: SupabaseClient) {
    this.client = client;
  }

  async hit(key: string, windowMs: number): Promise<RateLimitHitResult> {
    const { data, error } = await this.client.rpc("rate_limit_hit", {
      p_key: key,
      p_window_ms: windowMs,
    });

    if (error) {
      throw new Error(
        `[rate-limit] PostgreSQL RPC rate_limit_hit failed: ${error.message}`,
      );
    }

    // The RPC returns an array of rows (TABLE return type).
    // We expect exactly one row with { hit_count, reset_at }.
    const row = Array.isArray(data) ? data[0] : data;

    if (!row || typeof row.hit_count === "undefined" || typeof row.reset_at === "undefined") {
      throw new Error(
        "[rate-limit] PostgreSQL RPC rate_limit_hit returned unexpected shape: " +
          JSON.stringify(data),
      );
    }

    // Convert the PostgreSQL timestamptz to a Unix timestamp in milliseconds.
    const resetAtMs = new Date(row.reset_at).getTime();

    if (!Number.isFinite(resetAtMs)) {
      throw new Error(
        `[rate-limit] Invalid reset_at from PostgreSQL: ${String(row.reset_at)}`,
      );
    }

    return {
      count: Number(row.hit_count),
      resetAt: resetAtMs,
    };
  }
}
