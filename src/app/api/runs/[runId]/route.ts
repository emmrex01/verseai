import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export async function GET(_request: Request, ctx: RouteContext<"/api/runs/[runId]">) {
  const { runId } = await ctx.params;
  const supabase = await createClient();

  // Authenticate before touching the database.
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return NextResponse.json({ error: "Sign in first." }, { status: 401 });

  // Filter by owner as well as relying on RLS.
  const { data } = await supabase
    .from("analysis_runs")
    .select("id, status, stage, progress, error, chapters_reused, words_billed")
    .eq("id", runId)
    .eq("owner_id", auth.user.id)
    .maybeSingle();
  if (!data) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(data);
}
