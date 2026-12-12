-- ==========================================================================
-- Rate limiting tables and atomic functions.
--
-- This migration is PREPARED but NOT APPLIED. It will be applied when the
-- Supabase project is configured in a later milestone.
--
-- Design notes:
-- 1. Uses a transaction-level advisory lock (pg_advisory_xact_lock) keyed
--    by the rate-limit key's hash. This guarantees that two concurrent
--    requests against the same key cannot both observe a pre-increment count.
-- 2. The advisory lock is automatically released when the transaction ends,
--    so there is no risk of lock leaks.
-- 3. Expired records are cleaned up by a separate function that should be
--    called periodically (e.g. via pg_cron every hour).
-- 4. The table uses a BRIN index on created_at for efficient time-range
--    cleanup, and a btree index on (key, created_at) for the counting query.
-- ==========================================================================

-- Table: one row per rate-limit hit.
CREATE TABLE IF NOT EXISTS rate_limit_hits (
  id         bigint       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  key        text         NOT NULL,
  created_at timestamptz  NOT NULL DEFAULT now()
);

-- Index for the counting query in rate_limit_hit().
CREATE INDEX IF NOT EXISTS idx_rate_limit_hits_key_time
  ON rate_limit_hits (key, created_at);

-- Index for the cleanup function's time-range delete.
CREATE INDEX IF NOT EXISTS idx_rate_limit_hits_created_at_brin
  ON rate_limit_hits USING brin (created_at);

-- -------------------------------------------------------------------------
-- Atomic hit-and-count function.
--
-- Uses pg_advisory_xact_lock to serialise concurrent calls for the same key.
-- The lock ID is derived from the key's hash (hashtext), so different keys
-- do not block each other. The lock is released automatically when the
-- calling transaction (or the implicit single-statement transaction) ends.
--
-- Returns:
--   hit_count — number of requests in the current window, INCLUDING this one.
--   reset_at  — timestamp when the current window expires.
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION rate_limit_hit(
  p_key        text,
  p_window_ms  bigint
)
RETURNS TABLE(hit_count bigint, reset_at timestamptz)
LANGUAGE plpgsql
AS $$
DECLARE
  lock_id     bigint := hashtext(p_key);
  window_start timestamptz;
BEGIN
  -- Acquire a transaction-level advisory lock for this key.
  -- This serialises concurrent calls so only one transaction at a time
  -- can insert and count for the same key.
  PERFORM pg_advisory_xact_lock(lock_id);

  window_start := now() - make_interval(secs => p_window_ms / 1000.0);

  -- Insert the new hit.
  INSERT INTO rate_limit_hits (key, created_at) VALUES (p_key, now());

  -- Count all hits in the window (including the one just inserted) and return.
  RETURN QUERY
  SELECT
    count(*)::bigint AS hit_count,
    (now() + make_interval(secs => p_window_ms / 1000.0)) AS reset_at
  FROM rate_limit_hits rh
  WHERE rh.key = p_key
    AND rh.created_at > window_start;
END;
$$;

-- -------------------------------------------------------------------------
-- Cleanup function: delete expired records.
--
-- Call this periodically (e.g. every hour via pg_cron) to prevent unbounded
-- table growth. The retention period should be at least as long as the
-- longest rate-limit window (currently 24 hours for free-check).
--
-- Returns the number of deleted rows.
--
-- Example pg_cron schedule (apply manually after migration):
--   SELECT cron.schedule('rate-limit-cleanup', '0 * * * *',
--     $$SELECT rate_limit_cleanup(48)$$);
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION rate_limit_cleanup(retention_hours int DEFAULT 48)
RETURNS bigint
LANGUAGE plpgsql
AS $$
DECLARE
  deleted_count bigint;
BEGIN
  DELETE FROM rate_limit_hits
  WHERE created_at < now() - make_interval(hours => retention_hours);

  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

-- -------------------------------------------------------------------------
-- RLS: rate_limit_hits should NOT be accessible to end users.
-- Only the service role (used by the application server) may read/write.
-- -------------------------------------------------------------------------
ALTER TABLE rate_limit_hits ENABLE ROW LEVEL SECURITY;

-- No RLS policies are created, which means anon and authenticated roles
-- have no access to the table. Only the service_role (which bypasses RLS)
-- can read or write rows.

-- -------------------------------------------------------------------------
-- Function permissions: restrict execution to the service role only.
--
-- Both functions default to SECURITY INVOKER (the caller's permissions),
-- so they cannot escalate privileges. We additionally revoke EXECUTE from
-- PUBLIC so that ordinary authenticated users cannot call them at all —
-- even though RLS would block the underlying table operations, explicit
-- permission denial is defence in depth.
-- -------------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION rate_limit_hit(text, bigint) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION rate_limit_hit(text, bigint) TO service_role;

REVOKE EXECUTE ON FUNCTION rate_limit_cleanup(int) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION rate_limit_cleanup(int) TO service_role;
