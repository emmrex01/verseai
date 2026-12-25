/**
 * Minimal in-memory stand-in for the Supabase clients, for handler tests.
 *
 * Unlike a stub that always returns null, this stores rows and applies the
 * filters the code actually sends. It does NOT run PostgreSQL policies:
 * `rls: true` only imitates an "owner_id = current user" rule.
 */
export type Row = Record<string, unknown>;

export interface Call {
  client: "user" | "admin";
  target: string;
  op: "select" | "insert" | "update" | "delete" | "upsert" | "rpc" | "storage.list" | "storage.remove";
  filters: [string, unknown][];
  payload?: unknown;
}

export interface FakeState {
  user: { id: string; email: string } | null;
  tables: Record<string, Row[]>;
  calls: Call[];
  rls: boolean;
}

export const freshState = (): FakeState => ({ user: null, tables: {}, calls: [], rls: false });

export function fakeClient(state: FakeState, client: "user" | "admin") {
  function from(target: string) {
    const call: Call = { client, target, op: "select", filters: [] };
    const tests: ((r: Row) => boolean)[] = [];
    let recorded = false;

    const run = () => {
      if (!recorded) state.calls.push(call);
      recorded = true;
      if (call.op === "insert" || call.op === "upsert") {
        const rows = [call.payload].flat() as Row[];
        return rows.map((r, i) => ({ id: `new-${i}`, ...r }));
      }
      return (state.tables[target] ?? []).filter(
        (r) => tests.every((t) => t(r)) && (client === "admin" || !state.rls || r.owner_id === state.user?.id),
      );
    };

    const q = {
      select: () => q,
      order: () => q,
      limit: () => q,
      gte: () => q,
      lte: () => q,
      range: () => q,
      neq(col: string, value: unknown) {
        call.filters.push([`${col}!`, value]);
        tests.push((r) => r[col] !== value);
        return q;
      },
      eq(col: string, value: unknown) {
        call.filters.push([col, value]);
        tests.push((r) => r[col] === value);
        return q;
      },
      in(col: string, values: unknown[]) {
        call.filters.push([col, values]);
        tests.push((r) => values.includes(r[col]));
        return q;
      },
      insert: (payload: unknown) => ((call.op = "insert"), (call.payload = payload), q),
      upsert: (payload: unknown) => ((call.op = "upsert"), (call.payload = payload), q),
      update: (payload: unknown) => ((call.op = "update"), (call.payload = payload), q),
      delete: () => ((call.op = "delete"), q),
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      single: async () => {
        const row = run()[0];
        return { data: row ?? null, error: row ? null : { message: "no rows" } };
      },
      then: (resolve: (v: { data: Row[]; error: null; count: number }) => unknown) => {
        const data = run();
        return Promise.resolve({ data, error: null, count: data.length }).then(resolve);
      },
    };
    return q;
  }

  return {
    auth: {
      getUser: async () => ({ data: { user: state.user }, error: state.user ? null : { message: "invalid session" } }),
      exchangeCodeForSession: async (code: string) => ({ error: code === "bad" ? { message: "bad code" } : null }),
    },
    from,
    rpc: async (target: string) => {
      state.calls.push({ client, target, op: "rpc", filters: [] });
      return {
        data: {
          users: 0, signups_7d: 0, signups_30d: 0, funnel: {}, plans: {}, cancelling: 0,
          ai_cost_30d: {}, free_tool_cost_30d: 0, free_tool_runs_30d: 0, words_analyzed_30d: 0,
          jobs: { queued: 0, running: 0, succeeded_7d: 0, failed_7d: 0, avg_minutes_7d: null },
          failed_runs: [], recent_users: [],
        },
        error: null,
      };
    },
    storage: {
      from: () => ({
        list: async (path: string) => {
          state.calls.push({ client, target: path, op: "storage.list", filters: [] });
          return { data: [{ name: "v1.docx" }], error: null };
        },
        remove: async (paths: string[]) => {
          state.calls.push({ client, target: paths.join(","), op: "storage.remove", filters: [] });
          return { error: null };
        },
      }),
    },
  };
}
