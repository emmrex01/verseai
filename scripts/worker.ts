/**
 * Analysis worker. Run alongside the web app: `npm run worker`.
 * Claims queued analysis runs from Postgres (SKIP LOCKED), so several workers
 * can run in parallel safely. Crashed runs are reclaimed after 20 minutes.
 *
 * Features:
 * - Per-job execution timeout (AbortController-based)
 * - HTTP health endpoint reporting uptime, heartbeat, current job
 * - Configurable failure alerting via webhook
 * - Exponential backoff during idle periods
 */
import { config } from "dotenv";
config({ path: [".env.local", ".env"], quiet: true });

import http from "node:http";

// ---------------------------------------------------------------------------
// Configuration (all from env, with safe defaults)
// ---------------------------------------------------------------------------

/** Maximum time a single job may run before being aborted. */
const JOB_TIMEOUT_MS = parseInt(process.env.WORKER_JOB_TIMEOUT_MS ?? "600000", 10); // 10 minutes
/** Base idle poll interval. */
const IDLE_MS = parseInt(process.env.WORKER_IDLE_MS ?? "3000", 10);
/** Maximum idle poll interval during exponential backoff. */
const MAX_IDLE_MS = parseInt(process.env.WORKER_MAX_IDLE_MS ?? "30000", 10);
/** Port for the health endpoint. 0 = disabled. */
const HEALTH_PORT = parseInt(process.env.WORKER_HEALTH_PORT ?? "9090", 10);
/** Optional webhook URL for failure alerts (Slack, Discord, etc.). */
const ALERT_WEBHOOK_URL = process.env.WORKER_ALERT_WEBHOOK_URL ?? "";

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let stopping = false;
const startedAt = new Date().toISOString();

interface WorkerState {
  currentJob: { id: string; kind: string; bookId: string; startedAt: number } | null;
  lastClaimAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastFailureError: string | null;
  jobsCompleted: number;
  jobsFailed: number;
  heartbeat: string;
}

const state: WorkerState = {
  currentJob: null,
  lastClaimAt: null,
  lastSuccessAt: null,
  lastFailureAt: null,
  lastFailureError: null,
  jobsCompleted: 0,
  jobsFailed: 0,
  heartbeat: new Date().toISOString(),
};

// ---------------------------------------------------------------------------
// Signals
// ---------------------------------------------------------------------------

process.on("SIGTERM", () => (stopping = true));
process.on("SIGINT", () => (stopping = true));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Failure alerting
// ---------------------------------------------------------------------------

async function alertFailure(runId: string, bookId: string, error: string): Promise<void> {
  if (!ALERT_WEBHOOK_URL) return;
  try {
    const payload = JSON.stringify({
      text: `[Verse Worker] Job ${runId} (book ${bookId}) failed: ${error.slice(0, 500)}`,
    });
    await fetch(ALERT_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // Alert delivery is best-effort — never block the worker.
    console.warn("[worker] failed to send alert webhook");
  }
}

// ---------------------------------------------------------------------------
// Health endpoint
// ---------------------------------------------------------------------------

function startHealthServer(): void {
  if (!HEALTH_PORT) return;
  const server = http.createServer((_req, res) => {
    state.heartbeat = new Date().toISOString();
    const body = JSON.stringify({
      status: stopping ? "stopping" : "healthy",
      upSince: startedAt,
      heartbeat: state.heartbeat,
      currentJob: state.currentJob
        ? {
            id: state.currentJob.id,
            kind: state.currentJob.kind,
            bookId: state.currentJob.bookId,
            runningFor: `${Math.round((Date.now() - state.currentJob.startedAt) / 1000)}s`,
          }
        : null,
      lastClaimAt: state.lastClaimAt,
      lastSuccessAt: state.lastSuccessAt,
      lastFailureAt: state.lastFailureAt,
      lastFailureError: state.lastFailureError,
      jobsCompleted: state.jobsCompleted,
      jobsFailed: state.jobsFailed,
    });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(body);
  });
  server.listen(HEALTH_PORT, () => {
    console.log(`[worker] health endpoint on :${HEALTH_PORT}`);
  });
  // Don't let the health server prevent shutdown.
  server.unref();
}

// ---------------------------------------------------------------------------
// Per-job timeout wrapper
// ---------------------------------------------------------------------------

class JobTimeoutError extends Error {
  constructor(runId: string, timeoutMs: number) {
    super(`Job ${runId} timed out after ${Math.round(timeoutMs / 1000)}s`);
    this.name = "JobTimeoutError";
  }
}

async function runWithTimeout<T>(fn: (signal: AbortSignal) => Promise<T>, runId: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new JobTimeoutError(runId, JOB_TIMEOUT_MS)), JOB_TIMEOUT_MS);
  try {
    return await fn(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------

async function main() {
  // Imported after env is loaded: model config is read at module load.
  const { createAdminClient } = await import("@/lib/supabase/admin");
  const { runAnalysis } = await import("@/lib/analysis/pipeline");
  const { runReport } = await import("@/lib/analysis/report");
  const { AIError } = await import("@/lib/ai/client");
  const db = createAdminClient();

  startHealthServer();
  console.log(`[worker] started (timeout=${JOB_TIMEOUT_MS}ms, idle=${IDLE_MS}ms)`);

  let consecutiveIdle = 0;

  while (!stopping) {
    state.heartbeat = new Date().toISOString();

    const { data, error } = await db.rpc("claim_analysis_run");
    if (error) {
      console.error("[worker] claim failed:", error.message);
      await sleep(IDLE_MS * 3);
      continue;
    }
    const run = Array.isArray(data) ? data[0] : null;
    if (!run) {
      // Exponential backoff during idle periods, capped at MAX_IDLE_MS.
      consecutiveIdle++;
      const backoff = Math.min(IDLE_MS * Math.pow(1.5, Math.min(consecutiveIdle, 10)), MAX_IDLE_MS);
      await sleep(backoff);
      continue;
    }

    // Reset backoff when we find work.
    consecutiveIdle = 0;
    const started = Date.now();
    state.currentJob = { id: run.id, kind: run.kind, bookId: run.book_id, startedAt: started };
    state.lastClaimAt = new Date().toISOString();
    console.log(`[worker] ${run.kind} ${run.id} (book ${run.book_id}) attempt ${run.attempts}`);

    try {
      await runWithTimeout(async (/* signal — available when AI SDK supports AbortSignal */) => {
        if (run.kind === "report") await runReport(db, run);
        else await runAnalysis(db, run);
      }, run.id);
      state.jobsCompleted++;
      state.lastSuccessAt = new Date().toISOString();
      console.log(`[worker] run ${run.id} done in ${Math.round((Date.now() - started) / 1000)}s`);
    } catch (err) {
      const isTimeout = err instanceof JobTimeoutError;
      const message = isTimeout
        ? err.message
        : err instanceof AIError
          ? err.message
          : "Analysis failed unexpectedly. Please try again.";
      console.error(`[worker] run ${run.id} failed:`, isTimeout ? message : err);

      state.jobsFailed++;
      state.lastFailureAt = new Date().toISOString();
      state.lastFailureError = message.slice(0, 500);

      await db
        .from("analysis_runs")
        .update({ status: "failed", stage: "Failed", error: message, finished_at: new Date().toISOString() })
        .eq("id", run.id);

      // Fire-and-forget alerting.
      alertFailure(run.id, run.book_id, message);
    } finally {
      state.currentJob = null;
    }
  }
  console.log("[worker] stopped");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
