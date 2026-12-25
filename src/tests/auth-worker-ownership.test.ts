/**
 * EXECUTION TESTS for the service-role worker functions (not route handlers).
 * The database and every AI stage are faked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fakeClient, freshState, type FakeState } from "./helpers/fake-supabase";

const h = vi.hoisted(() => ({ prompt: "" }));

vi.mock("@/lib/ai/client", () => ({
  emptyUsage: () => ({ inputTokens: 0, outputTokens: 0, costUsd: 0 }),
  addUsage: (a: object) => a,
  mapLimit: async <T, R>(items: T[], _n: number, fn: (x: T) => Promise<R>) => Promise.all(items.map(fn)),
  callStructured: async (req: { user: string }) => {
    h.prompt = req.user;
    throw new Error("STOP_AT_AI");
  },
}));
vi.mock("@/lib/analysis/extract", () => ({
  PIPELINE_VERSION: 1,
  textMetrics: () => ({ dialogue_ratio: 0 }),
  extractChapter: async () => {
    throw new Error("UNEXPECTED_EXTRACTION");
  },
}));
vi.mock("@/lib/analysis/graph", () => ({ buildGraph: async () => ({ graph: { entities: [], relationships: [], events: [] }, usage: {} }) }));
vi.mock("@/lib/analysis/profiles", () => ({ profileCharacters: async () => ({ profiles: new Map(), usage: {} }) }));
vi.mock("@/lib/analysis/checks", () => {
  const none = async () => ({ issues: [], usage: {} });
  return {
    findContradictions: none,
    findTimelineIssues: none,
    findUnresolvedThreads: none,
    findPacingNotes: () => [],
    sortIssues: (x: unknown[]) => x,
  };
});

let state: FakeState;
const db = () => fakeClient(state, "admin") as unknown as SupabaseClient;
/** A run owned by user-a whose version id belongs to user-b's book. */
const run = { id: "run-a", book_id: "book-a", version_id: "v-of-b", owner_id: "user-a", chapter_limit: null };

beforeEach(() => {
  h.prompt = "";
  state = freshState();
  state.tables.books = [{ id: "book-a", title: "Mine", kind: "fiction", genre: null }];
  state.tables.chapters = [{ id: "c-b", version_id: "v-of-b", book_id: "book-b", idx: 0, title: "VICTIM CHAPTER", word_count: 5, content_hash: "h", metrics: {} }];
  state.tables.paragraphs = [{ chapter_id: "c-b", idx: 0, text: "VICTIM TEXT" }];
});

describe("worker reads stay inside the run's own book", () => {
  it("runAnalysis never loads another book's paragraphs", async () => {
    const { runAnalysis } = await import("@/lib/analysis/pipeline");
    await runAnalysis(db(), run).catch(() => {});
    expect(state.calls.map((c) => c.target)).not.toContain("paragraphs");
  });

  it("runAnalysis ignores dismissals planted by another user", async () => {
    const { runAnalysis } = await import("@/lib/analysis/pipeline");
    await runAnalysis(db(), run).catch(() => {});
    const read = state.calls.find((c) => c.target === "issue_dismissals");
    expect(read?.filters).toContainEqual(["owner_id", "user-a"]);
  });

  it("runReport puts neither another book's text nor another user's issues in the prompt", async () => {
    state.tables.issues = [{ book_id: "book-a", owner_id: "user-b", status: "open", severity: "low", category: "plot", title: "PLANTED ISSUE" }];
    const { runReport } = await import("@/lib/analysis/report");
    await expect(runReport(db(), run)).rejects.toThrow("STOP_AT_AI");
    expect(h.prompt).not.toContain("VICTIM");
    expect(h.prompt).not.toContain("PLANTED ISSUE");
  });
});
