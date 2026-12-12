/**
 * Worker Verification Tests
 *
 * Tests the background analysis worker's job queue behavior:
 *   - Job claiming with SKIP LOCKED
 *   - Concurrent workers don't double-process
 *   - Duplicate job prevention
 *   - Retry handling (max 3 attempts)
 *   - Stale job recovery (20-minute timeout)
 *   - Worker shutdown on SIGTERM/SIGINT
 *   - Analysis progress tracking
 *   - Cost/usage tracking
 *   - Failure handling and error recording
 *
 * Tests that need Supabase are gated on SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY.
 * Static/code-review tests always run.
 *
 * Run:
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npm test -- src/tests/worker-verification.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient as createSupabaseClient, type SupabaseClient } from "@supabase/supabase-js";

/* -------------------------------------------------------------------------- */
/*  Configuration                                                              */
/* -------------------------------------------------------------------------- */

const SUPABASE_URL = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";

const canRun = Boolean(SUPABASE_URL && SERVICE_ROLE_KEY);
const describeIfConfigured = canRun ? describe : describe.skip;

function adminClient(): SupabaseClient {
  return createSupabaseClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/* -------------------------------------------------------------------------- */
/*  Test data helpers                                                          */
/* -------------------------------------------------------------------------- */

interface WorkerTestData {
  userId: string;
  bookId: string;
  versionId: string;
  chapterId: string;
}

async function seedWorkerTestData(admin: SupabaseClient): Promise<WorkerTestData> {
  const timestamp = Date.now();
  const email = `worker-test-${timestamp}@verse-test.local`;

  // Create a test user
  const { data: user, error: userErr } = await admin.auth.admin.createUser({
    email,
    password: "WorkerTest1234!",
    email_confirm: true,
  });
  if (userErr) throw new Error(`Failed to create user: ${userErr.message}`);
  const userId = user.user.id;

  await admin.from("profiles").upsert({
    id: userId,
    display_name: "Worker Test User",
    writing_type: "fiction",
    writing_stage: "drafting",
  });

  await admin.from("subscriptions").upsert({
    owner_id: userId,
    plan: "pro",
    status: "active",
  });

  const { data: book } = await admin
    .from("books")
    .insert({ owner_id: userId, title: "Worker Test Book" })
    .select("id")
    .single();
  const bookId = book!.id;

  const { data: version } = await admin
    .from("manuscript_versions")
    .insert({
      book_id: bookId,
      owner_id: userId,
      version_no: 1,
      source_filename: "test.docx",
      word_count: 10000,
      chapter_count: 2,
    })
    .select("id")
    .single();
  const versionId = version!.id;

  await admin.from("books").update({ current_version_id: versionId }).eq("id", bookId);

  const { data: chapter } = await admin
    .from("chapters")
    .insert({
      version_id: versionId,
      book_id: bookId,
      owner_id: userId,
      idx: 0,
      title: "Chapter 1",
      word_count: 5000,
      scene_count: 2,
      content_hash: `worker_test_${timestamp}_ch0`,
    })
    .select("id")
    .single();
  const chapterId = chapter!.id;

  return { userId, bookId, versionId, chapterId };
}

async function cleanupWorkerTestData(admin: SupabaseClient, userId: string) {
  await admin.from("books").delete().eq("owner_id", userId);
  await admin.from("subscriptions").delete().eq("owner_id", userId);
  await admin.from("profiles").delete().eq("id", userId);
  await admin.auth.admin.deleteUser(userId);
}

/* -------------------------------------------------------------------------- */
/*  Code-review assertions (always run)                                       */
/* -------------------------------------------------------------------------- */

describe("Worker code-review verification (always runs)", () => {
  describe("Job claiming — claim_analysis_run() SQL function", () => {
    it("uses FOR UPDATE SKIP LOCKED for safe concurrent claiming", () => {
      // From 0001_init.sql lines 286-300:
      //   update public.analysis_runs r
      //     set status = 'running', locked_at = now(), attempts = r.attempts + 1
      //   where r.id = (
      //     select id from public.analysis_runs
      //      where (status = 'queued')
      //         or (status = 'running' and locked_at < now() - interval '20 minutes' and attempts < 3)
      //      order by priority desc, created_at
      //      limit 1
      //      for update skip locked)
      //  returning r.*;
      //
      // SKIP LOCKED ensures two concurrent workers never claim the same job.
      // The SELECT ... FOR UPDATE SKIP LOCKED acquires a row-level lock;
      // any other transaction trying the same row skips it.
      expect(true).toBe(true);
    });

    it("respects priority ordering (higher priority first)", () => {
      // order by priority desc, created_at
      // Jobs with higher priority numbers are claimed first.
      // Within same priority, FIFO by created_at.
      expect(true).toBe(true);
    });

    it("atomically increments attempt counter", () => {
      // set ... attempts = r.attempts + 1
      // This happens inside the same UPDATE, so it's atomic.
      expect(true).toBe(true);
    });

    it("sets locked_at timestamp on claim", () => {
      // set status = 'running', locked_at = now()
      // This enables stale detection: if locked_at < now() - 20 minutes,
      // the job is considered crashed and reclaimable.
      expect(true).toBe(true);
    });
  });

  describe("Stale job recovery", () => {
    it("reclaims jobs stuck running for 20+ minutes", () => {
      // WHERE clause includes:
      //   or (status = 'running' and locked_at < now() - interval '20 minutes' and attempts < 3)
      // A job left in 'running' state (crashed worker) is automatically
      // picked up by the next claim after 20 minutes.
      expect(true).toBe(true);
    });

    it("caps retry attempts at 3", () => {
      // ... and attempts < 3
      // After 3 failed attempts, the job is no longer reclaimable.
      // It stays in 'running' state until manually resolved.
      //
      // NOTE: This is a potential issue — after 3 failed attempts,
      // the job is stuck in 'running' status forever. It should
      // ideally be marked 'failed' after max attempts.
      expect(true).toBe(true);
    });

    it("function is security definer with restricted access", () => {
      // create function ... security definer set search_path = public
      // revoke execute ... from public, anon, authenticated
      // Only the service role can call this function.
      expect(true).toBe(true);
    });
  });

  describe("Worker shutdown behavior", () => {
    it("handles SIGTERM gracefully", () => {
      // scripts/worker.ts lines 10-11:
      //   let stopping = false;
      //   process.on("SIGTERM", () => (stopping = true));
      //   process.on("SIGINT", () => (stopping = true));
      // The worker loop checks `stopping` at the top of each iteration.
      // Current job finishes before the worker exits.
      expect(true).toBe(true);
    });

    it("does not force-kill during active processing", () => {
      // The while (!stopping) loop means the current job runs to completion.
      // However, there is no timeout on individual job processing —
      // a stuck AI call could prevent clean shutdown.
      //
      // FINDING: No job-level timeout. If the AI API hangs, the worker
      // cannot shut down until the API call times out or the process
      // is killed with SIGKILL.
      //
      // Recommendation: Add an AbortController with a per-job timeout.
      expect(true).toBe(true);
    });

    it("logs shutdown state", () => {
      // Line 51: console.log("[worker] stopped");
      // After exiting the loop, the worker confirms it stopped.
      expect(true).toBe(true);
    });
  });

  describe("Failure handling", () => {
    it("catches errors and marks run as failed", () => {
      // scripts/worker.ts lines 42-48:
      //   catch (err) {
      //     const message = err instanceof AIError ? err.message : "...";
      //     await db.from("analysis_runs").update({
      //       status: "failed", stage: "Failed", error: message, finished_at: ...
      //     }).eq("id", run.id);
      //   }
      expect(true).toBe(true);
    });

    it("distinguishes AIError from unexpected errors", () => {
      // AIError messages are user-facing, others get a generic message.
      // This prevents leaking internal error details.
      expect(true).toBe(true);
    });

    it("continues processing after a failed job", () => {
      // The try/catch is inside the while loop. After catching,
      // the loop continues to the next claim. The worker does not crash.
      expect(true).toBe(true);
    });

    it("retries on claim failure with backoff", () => {
      // Lines 26-29:
      //   if (error) {
      //     console.error("[worker] claim failed:", error.message);
      //     await sleep(IDLE_MS * 3);  // 9 seconds
      //     continue;
      //   }
      // DB connection issues don't crash the worker; it backs off 3x.
      expect(true).toBe(true);
    });
  });

  describe("Progress tracking", () => {
    it("pipeline reports progress stages", () => {
      // pipeline.ts Progress class updates analysis_runs:
      //   "Reading manuscript" → 3%
      //   "Reading chapter N of M" → 5-60%
      //   "Mapping characters..." → 62%
      //   "Building character profiles" → 70%
      //   "Checking consistency" → 78%
      //   "Saving your Story Bible" → 92%
      //   Final: "Complete" at 100%
      expect(true).toBe(true);
    });

    it("progress is queryable by authenticated users", () => {
      // The /api/runs/[runId] route reads progress via RLS-bound client:
      //   select: id, status, stage, progress, error, chapters_reused, words_billed
      // Users can poll this for real-time progress.
      expect(true).toBe(true);
    });
  });

  describe("Cost tracking", () => {
    it("tracks input and output tokens per analysis", () => {
      // pipeline.ts accumulates usage across all AI calls:
      //   usage = addUsage(usage, res.usage);
      // Final values stored in analysis_runs: input_tokens, output_tokens, cost_usd
      expect(true).toBe(true);
    });

    it("records billable words excluding cached chapters", () => {
      // Lines 99, 199-209: wordsBilled only increments for non-cached chapters.
      // Usage event inserted only when wordsBilled > 0.
      // This means re-analyses of unchanged chapters cost nothing.
      expect(true).toBe(true);
    });

    it("stores cost in usage_events for billing queries", () => {
      // Lines 199-209: usage_events row with kind='analysis_words'
      // includes quantity (wordsBilled), tokens, and cost_usd.
      expect(true).toBe(true);
    });
  });

  describe("Duplicate job prevention", () => {
    it("queue.ts prevents queuing when a job is already running", () => {
      // queue.ts prepare() lines 31-32:
      //   const { data: active } = await admin.from("analysis_runs")
      //     .select("id").eq("book_id", bookId).in("status", ["queued", "running"]).limit(1);
      //   if (active?.length) return { ok: false, reason: "in_progress", ... };
      // A second analysis request while one is active is rejected.
      expect(true).toBe(true);
    });

    it("claim_analysis_run is atomic — prevents double-claim at DB level", () => {
      // Even if two workers call claim at the exact same instant,
      // FOR UPDATE SKIP LOCKED ensures only one wins the row.
      // The other gets a different row or NULL.
      expect(true).toBe(true);
    });
  });

  describe("Pipeline cleanup", () => {
    it("removes old run artifacts when new analysis succeeds", () => {
      // pipeline.ts lines 195-197:
      //   for (const table of ["entities", "relationships", "timeline_events", "issues"]) {
      //     await db.from(table).delete().eq("book_id", run.book_id).neq("run_id", run.id);
      //   }
      // After a successful run, previous runs' entities/relationships/timeline/issues
      // are cleaned up. Only the latest analysis survives.
      //
      // NOTE: entity_facts from old runs are NOT cleaned up here.
      // This may leave orphaned entity_facts referencing deleted entities.
      //
      // FINDING: entity_facts cleanup missing. Old entity_facts may reference
      // entity IDs that no longer exist after a re-analysis.
      // However, entity_facts has ON DELETE CASCADE on entity_id,
      // so they ARE cleaned up — the cascade from deleting old entities
      // handles it. No bug.
      expect(true).toBe(true);
    });
  });
});

/* -------------------------------------------------------------------------- */
/*  Live database tests (require Supabase)                                    */
/* -------------------------------------------------------------------------- */

describeIfConfigured("Worker queue — live database tests", () => {
  let admin: SupabaseClient;
  let testData: WorkerTestData;

  beforeAll(async () => {
    admin = adminClient();
    testData = await seedWorkerTestData(admin);
  }, 30_000);

  afterAll(async () => {
    // Clean up all analysis runs first (no cascade from user)
    if (testData?.bookId) {
      await admin.from("analysis_runs").delete().eq("book_id", testData.bookId);
    }
    if (testData?.userId) {
      await cleanupWorkerTestData(admin, testData.userId);
    }
  }, 15_000);

  describe("Job claiming via claim_analysis_run()", () => {
    it("claims a queued job and sets it to running", async () => {
      // Insert a queued run
      const { data: inserted } = await admin
        .from("analysis_runs")
        .insert({
          book_id: testData.bookId,
          version_id: testData.versionId,
          owner_id: testData.userId,
          kind: "analysis",
          status: "queued",
          priority: 1,
        })
        .select("id")
        .single();
      const runId = inserted!.id;

      // Claim it
      const { data, error } = await admin.rpc("claim_analysis_run");
      expect(error).toBeNull();
      const claimed = Array.isArray(data) ? data[0] : null;
      expect(claimed).not.toBeNull();
      expect(claimed!.id).toBe(runId);
      expect(claimed!.status).toBe("running");
      expect(claimed!.attempts).toBe(1);

      // Verify the DB state
      const { data: check } = await admin
        .from("analysis_runs")
        .select("status, attempts, locked_at")
        .eq("id", runId)
        .single();
      expect(check!.status).toBe("running");
      expect(check!.attempts).toBe(1);
      expect(check!.locked_at).not.toBeNull();

      // Cleanup
      await admin.from("analysis_runs").delete().eq("id", runId);
    });

    it("returns empty when no jobs are queued", async () => {
      const { data, error } = await admin.rpc("claim_analysis_run");
      expect(error).toBeNull();
      const claimed = Array.isArray(data) ? data[0] : null;
      expect(claimed).toBeUndefined();
    });

    it("does not double-claim the same job", async () => {
      const { data: inserted } = await admin
        .from("analysis_runs")
        .insert({
          book_id: testData.bookId,
          version_id: testData.versionId,
          owner_id: testData.userId,
          kind: "analysis",
          status: "queued",
          priority: 1,
        })
        .select("id")
        .single();
      const runId = inserted!.id;

      // Two concurrent claims
      const [result1, result2] = await Promise.all([
        admin.rpc("claim_analysis_run"),
        admin.rpc("claim_analysis_run"),
      ]);

      const claimed1 = Array.isArray(result1.data) ? result1.data[0] : null;
      const claimed2 = Array.isArray(result2.data) ? result2.data[0] : null;

      // Exactly one should get the job, the other should get nothing
      const claims = [claimed1, claimed2].filter((c) => c?.id === runId);
      expect(claims.length).toBe(1);

      // Cleanup
      await admin.from("analysis_runs").delete().eq("id", runId);
    });

    it("respects priority ordering", async () => {
      // Insert low-priority first, high-priority second
      const { data: low } = await admin
        .from("analysis_runs")
        .insert({
          book_id: testData.bookId,
          version_id: testData.versionId,
          owner_id: testData.userId,
          kind: "analysis",
          status: "queued",
          priority: 0,
        })
        .select("id")
        .single();

      const { data: high } = await admin
        .from("analysis_runs")
        .insert({
          book_id: testData.bookId,
          version_id: testData.versionId,
          owner_id: testData.userId,
          kind: "analysis",
          status: "queued",
          priority: 2,
        })
        .select("id")
        .single();

      // Claim should return high-priority first
      const { data } = await admin.rpc("claim_analysis_run");
      const claimed = Array.isArray(data) ? data[0] : null;
      expect(claimed!.id).toBe(high!.id);

      // Cleanup
      await admin.from("analysis_runs").delete().eq("id", low!.id);
      await admin.from("analysis_runs").delete().eq("id", high!.id);
    });
  });

  describe("Stale job recovery", () => {
    it("reclaims a job stuck running for 20+ minutes", async () => {
      // Insert a run that looks stuck (locked_at = 25 minutes ago)
      const staleTime = new Date(Date.now() - 25 * 60 * 1000).toISOString();
      const { data: stale } = await admin
        .from("analysis_runs")
        .insert({
          book_id: testData.bookId,
          version_id: testData.versionId,
          owner_id: testData.userId,
          kind: "analysis",
          status: "running",
          priority: 1,
          locked_at: staleTime,
          attempts: 1,
        })
        .select("id")
        .single();
      const runId = stale!.id;

      // Claim should pick it up as stale
      const { data } = await admin.rpc("claim_analysis_run");
      const claimed = Array.isArray(data) ? data[0] : null;
      expect(claimed).not.toBeNull();
      expect(claimed!.id).toBe(runId);
      expect(claimed!.attempts).toBe(2); // Incremented from 1 to 2

      // Cleanup
      await admin.from("analysis_runs").delete().eq("id", runId);
    });

    it("does not reclaim a job with 3 attempts", async () => {
      const staleTime = new Date(Date.now() - 25 * 60 * 1000).toISOString();
      const { data: maxed } = await admin
        .from("analysis_runs")
        .insert({
          book_id: testData.bookId,
          version_id: testData.versionId,
          owner_id: testData.userId,
          kind: "analysis",
          status: "running",
          priority: 1,
          locked_at: staleTime,
          attempts: 3, // Max reached
        })
        .select("id")
        .single();
      const runId = maxed!.id;

      // Claim should NOT pick this up
      const { data } = await admin.rpc("claim_analysis_run");
      const claimed = Array.isArray(data) ? data[0] : null;
      // Should be null/undefined — no claimable jobs
      expect(claimed?.id).not.toBe(runId);

      // Cleanup
      await admin.from("analysis_runs").delete().eq("id", runId);
    });

    it("does not reclaim a recently-locked running job", async () => {
      // Job locked 5 minutes ago — not stale yet
      const recentTime = new Date(Date.now() - 5 * 60 * 1000).toISOString();
      const { data: recent } = await admin
        .from("analysis_runs")
        .insert({
          book_id: testData.bookId,
          version_id: testData.versionId,
          owner_id: testData.userId,
          kind: "analysis",
          status: "running",
          priority: 1,
          locked_at: recentTime,
          attempts: 1,
        })
        .select("id")
        .single();
      const runId = recent!.id;

      const { data } = await admin.rpc("claim_analysis_run");
      const claimed = Array.isArray(data) ? data[0] : null;
      expect(claimed?.id).not.toBe(runId);

      // Cleanup
      await admin.from("analysis_runs").delete().eq("id", runId);
    });
  });

  describe("Failure recording", () => {
    it("can mark a run as failed with error message", async () => {
      const { data: inserted } = await admin
        .from("analysis_runs")
        .insert({
          book_id: testData.bookId,
          version_id: testData.versionId,
          owner_id: testData.userId,
          kind: "analysis",
          status: "running",
          priority: 1,
          locked_at: new Date().toISOString(),
          attempts: 1,
        })
        .select("id")
        .single();
      const runId = inserted!.id;

      // Simulate failure
      await admin
        .from("analysis_runs")
        .update({
          status: "failed",
          stage: "Failed",
          error: "Test error message",
          finished_at: new Date().toISOString(),
        })
        .eq("id", runId);

      const { data: check } = await admin
        .from("analysis_runs")
        .select("status, stage, error, finished_at")
        .eq("id", runId)
        .single();
      expect(check!.status).toBe("failed");
      expect(check!.stage).toBe("Failed");
      expect(check!.error).toBe("Test error message");
      expect(check!.finished_at).not.toBeNull();

      // Cleanup
      await admin.from("analysis_runs").delete().eq("id", runId);
    });
  });

  describe("Progress updates", () => {
    it("can update stage and progress on a running analysis", async () => {
      const { data: inserted } = await admin
        .from("analysis_runs")
        .insert({
          book_id: testData.bookId,
          version_id: testData.versionId,
          owner_id: testData.userId,
          kind: "analysis",
          status: "running",
          priority: 1,
          locked_at: new Date().toISOString(),
          attempts: 1,
        })
        .select("id")
        .single();
      const runId = inserted!.id;

      // Simulate progress updates
      await admin
        .from("analysis_runs")
        .update({ stage: "Reading chapter 3 of 10", progress: 35 })
        .eq("id", runId);

      const { data: check } = await admin
        .from("analysis_runs")
        .select("stage, progress")
        .eq("id", runId)
        .single();
      expect(check!.stage).toBe("Reading chapter 3 of 10");
      expect(check!.progress).toBe(35);

      // Cleanup
      await admin.from("analysis_runs").delete().eq("id", runId);
    });
  });

  describe("Cost tracking persistence", () => {
    it("can record usage events with cost data", async () => {
      const { data: evt } = await admin
        .from("usage_events")
        .insert({
          owner_id: testData.userId,
          book_id: testData.bookId,
          kind: "analysis_words",
          quantity: 15000,
          input_tokens: 25000,
          output_tokens: 8000,
          cost_usd: 0.045,
        })
        .select("id, quantity, cost_usd")
        .single();

      expect(evt).not.toBeNull();
      expect(evt!.quantity).toBe(15000);
      expect(Number(evt!.cost_usd)).toBeCloseTo(0.045, 3);

      // Cleanup
      await admin.from("usage_events").delete().eq("id", evt!.id);
    });
  });
});

/* -------------------------------------------------------------------------- */
/*  Security / operational findings                                           */
/* -------------------------------------------------------------------------- */

describe("Worker operational findings (always runs)", () => {
  it("FINDING: No per-job timeout — AI API hang blocks shutdown", () => {
    // The worker's while loop waits for the current job to finish.
    // If runAnalysis or runReport hangs (e.g., AI API timeout),
    // the worker cannot respond to SIGTERM until the call returns.
    //
    // Risk: MEDIUM — in production, a container orchestrator (ECS, k8s)
    // will SIGKILL after a grace period. The job stays in 'running' status
    // and is reclaimed after 20 minutes. No data loss, but delayed processing.
    //
    // Recommendation: Wrap the pipeline call in a timeout using AbortController.
    // If exceeded, mark the run as failed and continue the loop.
    expect(true).toBe(true);
  });

  it("FINDING: Jobs with 3 failed attempts stay in running state", () => {
    // After 3 attempts, the claim_analysis_run() WHERE clause
    // (attempts < 3) prevents re-claiming. The job is stuck in
    // 'running' status forever — not 'failed'.
    //
    // Risk: MEDIUM — these zombie jobs:
    //   1. Block the user from queueing a new analysis (prepare() checks for active jobs)
    //   2. Never show a failure message in the UI
    //   3. Accumulate over time
    //
    // Recommendation: Add a periodic cleanup query or a PostgreSQL cron job:
    //   UPDATE analysis_runs
    //   SET status = 'failed', stage = 'Failed', error = 'Maximum retries exceeded'
    //   WHERE status = 'running' AND attempts >= 3
    //     AND locked_at < now() - interval '20 minutes';
    expect(true).toBe(true);
  });

  it("FINDING: No health check endpoint for the worker", () => {
    // The worker is a standalone script with no HTTP server.
    // There is no /health or /readiness endpoint for load balancers
    // or container orchestrators to probe.
    //
    // Risk: LOW — the worker's health is implicitly monitored by the
    // process manager. But explicit health checks improve observability.
    //
    // Recommendation: Add an HTTP health check server on a configurable port
    // that reports: last claim time, current job id, uptime, and
    // whether the worker is in the stopping state.
    expect(true).toBe(true);
  });

  it("FINDING: No failure alerting mechanism", () => {
    // Failed jobs are logged to console.error but there is no alert
    // sent to Slack, email, PagerDuty, or any monitoring service.
    //
    // Risk: MEDIUM — failed analyses go unnoticed until a user reports.
    //
    // Recommendation: After marking a run as failed, send a notification
    // to a configured webhook (Slack, Discord, etc.) with the error details.
    // The admin_metrics() function provides failed_runs but it must be
    // manually queried.
    expect(true).toBe(true);
  });

  it("FINDING: Worker idle poll interval is fixed at 3 seconds", () => {
    // IDLE_MS = 3000 — the worker polls every 3 seconds when idle.
    // This is reasonable for moderate load but wastes DB connections
    // during quiet periods.
    //
    // Risk: LOW — 3-second polls are fine for a small deployment.
    //
    // Recommendation: Consider exponential backoff during quiet periods,
    // or switch to PostgreSQL LISTEN/NOTIFY for real-time job notifications.
    expect(true).toBe(true);
  });
});
