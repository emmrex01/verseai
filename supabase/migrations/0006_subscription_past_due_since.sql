-- Track when a subscription first entered past_due status.
--
-- The grace period is anchored to past_due_since, NOT to current_period_end.
-- This ensures the grace window starts from the actual transition into
-- past_due, regardless of when in the billing cycle payment failed.
--
-- Set only on the first transition into past_due (not reset by repeated
-- webhook events while already past_due). Cleared when the subscription
-- recovers to active, trialing, or any other non-past_due status.

ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS past_due_since timestamptz;

-- No index needed — this column is checked per-row during webhook processing,
-- not queried across rows.
