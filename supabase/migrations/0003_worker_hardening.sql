-- ---------------------------------------------------------------------------
-- 0003_worker_hardening.sql
-- Fixes zombie jobs (stuck in 'running' after max attempts) and adds a
-- sweep function for operational cleanup.
-- ---------------------------------------------------------------------------

-- Replace the claim function to also sweep zombie jobs in the same call.
-- A zombie is a run with status = 'running', attempts >= 3 and locked_at
-- older than 20 minutes — it was retried the maximum number of times and
-- will never be claimed again, but was never marked as failed.
create or replace function public.claim_analysis_run() returns setof public.analysis_runs
language plpgsql security definer set search_path = public as $$
begin
  -- First, sweep zombie jobs: mark exhausted runs as failed so authors can retry.
  update public.analysis_runs
     set status   = 'failed',
         stage    = 'Failed',
         error    = 'Analysis failed after ' || attempts || ' attempts. Please try again.',
         finished_at = now()
   where status = 'running'
     and attempts >= 3
     and locked_at < now() - interval '20 minutes';

  -- Then claim the next eligible job.
  return query
  update public.analysis_runs r
     set status = 'running', locked_at = now(), attempts = r.attempts + 1
   where r.id = (
     select id from public.analysis_runs
      where (status = 'queued')
         or (status = 'running' and locked_at < now() - interval '20 minutes' and attempts < 3)
      order by priority desc, created_at
      limit 1
      for update skip locked)
  returning r.*;
end $$;
-- Access was already revoked in 0001; re-revoke for safety.
revoke execute on function public.claim_analysis_run() from public, anon, authenticated;

-- Standalone sweep function for use in a cron job or health check,
-- independent of the claim cycle.
create or replace function public.sweep_zombie_runs() returns integer
language plpgsql security definer set search_path = public as $$
declare
  swept integer;
begin
  update public.analysis_runs
     set status   = 'failed',
         stage    = 'Failed',
         error    = 'Analysis failed after ' || attempts || ' attempts. Please try again.',
         finished_at = now()
   where status = 'running'
     and attempts >= 3
     and locked_at < now() - interval '20 minutes';
  get diagnostics swept = row_count;
  return swept;
end $$;
revoke execute on function public.sweep_zombie_runs() from public, anon, authenticated;
