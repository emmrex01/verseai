-- Webhook event deduplication.
-- Stripe may deliver the same event multiple times (retries on timeout,
-- concurrent delivery). This table provides an atomic claim mechanism so
-- only one delivery of a given event ID processes the subscription update.
--
-- Lifecycle: processing → processed | failed
-- A concurrent INSERT on the same event_id hits the PK constraint and
-- gets safely rejected. Failed events can be retried on the next delivery.
-- Processing events whose lease has expired (configurable timeout, default
-- 5 minutes) can also be reclaimed, preventing permanently stuck events
-- when a server crashes mid-processing.


-- ---------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.processed_webhook_events (
  event_id      text        PRIMARY KEY,
  event_type    text        NOT NULL,
  status        text        NOT NULL DEFAULT 'processing'
                            CHECK (status IN ('processing', 'processed', 'failed')),
  processing_started_at  timestamptz NOT NULL DEFAULT now(),
  completed_at  timestamptz
);

-- BRIN index for efficient time-based cleanup of old records.
CREATE INDEX IF NOT EXISTS idx_webhook_events_processing_started_at_brin
  ON public.processed_webhook_events USING brin (processing_started_at);


-- ---------------------------------------------------------------------------
-- Atomic claim function
-- ---------------------------------------------------------------------------
-- Returns TRUE if the caller successfully claimed the event (may now process it).
-- Returns FALSE if the event was already claimed by another delivery and is
-- either still processing or already processed.
--
-- A 'failed' event can be reclaimed: the function flips it back to 'processing'
-- so Stripe retries succeed after transient errors.
--
-- A 'processing' event whose lease has expired (processing_started_at older
-- than p_lease_timeout_seconds) can also be reclaimed. This prevents events
-- from getting permanently stuck when a server crashes after claiming but
-- before completing. The lease ensures two active workers never process the
-- same event simultaneously — only expired leases are reclaimed.

CREATE OR REPLACE FUNCTION public.webhook_claim_event(
  p_event_id              text,
  p_event_type            text,
  p_lease_timeout_seconds int DEFAULT 300  -- 5 minutes
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  existing_status           text;
  existing_processing_start timestamptz;
BEGIN
  -- Fast path: try to insert first. This succeeds for the first delivery.
  BEGIN
    INSERT INTO public.processed_webhook_events (event_id, event_type, status)
    VALUES (p_event_id, p_event_type, 'processing');
    RETURN TRUE;
  EXCEPTION WHEN unique_violation THEN
    -- Another delivery already inserted this event. Check its status.
    NULL;
  END;

  -- If we get here, the event already exists. Lock the row to prevent
  -- concurrent reclaim races.
  SELECT status, processing_started_at
    INTO existing_status, existing_processing_start
    FROM public.processed_webhook_events
   WHERE event_id = p_event_id
     FOR UPDATE;

  -- Already processed: skip.
  IF existing_status = 'processed' THEN
    RETURN FALSE;
  END IF;

  -- Still processing: check whether the lease has expired.
  IF existing_status = 'processing' THEN
    IF existing_processing_start + make_interval(secs => p_lease_timeout_seconds) > now() THEN
      -- Lease still active — another worker is processing. Skip.
      RETURN FALSE;
    END IF;
    -- Lease expired — the original worker likely crashed. Reclaim.
    UPDATE public.processed_webhook_events
       SET status                = 'processing',
           event_type            = p_event_type,
           processing_started_at = now(),
           completed_at          = NULL
     WHERE event_id = p_event_id;
    RETURN TRUE;
  END IF;

  -- Failed: allow retry by reclaiming.
  IF existing_status = 'failed' THEN
    UPDATE public.processed_webhook_events
       SET status                = 'processing',
           event_type            = p_event_type,
           processing_started_at = now(),
           completed_at          = NULL
     WHERE event_id = p_event_id;
    RETURN TRUE;
  END IF;

  RETURN FALSE;
END;
$$;


-- ---------------------------------------------------------------------------
-- Mark event complete
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.webhook_complete_event(
  p_event_id text,
  p_status   text  -- 'processed' or 'failed'
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF p_status NOT IN ('processed', 'failed') THEN
    RAISE EXCEPTION 'Invalid status: %. Must be processed or failed.', p_status;
  END IF;

  UPDATE public.processed_webhook_events
     SET status       = p_status,
         completed_at = now()
   WHERE event_id = p_event_id;
END;
$$;


-- ---------------------------------------------------------------------------
-- Cleanup function: remove events older than retention period.
-- Call via pg_cron, e.g. daily: SELECT webhook_events_cleanup(72);
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.webhook_events_cleanup(
  retention_hours int DEFAULT 72
)
RETURNS bigint
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  removed bigint;
BEGIN
  DELETE FROM public.processed_webhook_events
   WHERE processing_started_at < now() - make_interval(hours => retention_hours);
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END;
$$;


-- ---------------------------------------------------------------------------
-- Security: RLS + restricted access
-- ---------------------------------------------------------------------------

ALTER TABLE public.processed_webhook_events ENABLE ROW LEVEL SECURITY;

-- No RLS policies → anon and authenticated roles cannot read/write at all.
-- Only the service_role (which bypasses RLS) can access this table.

REVOKE ALL ON public.processed_webhook_events FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.processed_webhook_events TO service_role;

REVOKE EXECUTE ON FUNCTION public.webhook_claim_event(text, text, int) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.webhook_claim_event(text, text, int) TO service_role;

REVOKE EXECUTE ON FUNCTION public.webhook_complete_event(text, text) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.webhook_complete_event(text, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.webhook_events_cleanup(int) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.webhook_events_cleanup(int) TO service_role;
