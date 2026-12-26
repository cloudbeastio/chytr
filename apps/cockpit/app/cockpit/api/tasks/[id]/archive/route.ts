import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import type { Task } from "@/lib/types";

/**
 * POST /cockpit/api/tasks/:id/archive — reversible metadata.archived=true flag
 * (no new column — see 2026-07-31_tasks-board-trello-mockup.html requirement #5).
 * Only meaningful on a `done` card; the board query filters archived rows out.
 */
export async function POST(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const { data: existing, error: getErr } = await auth.sb
      .from("tasks")
      .select("metadata")
      .eq("id", id)
      .maybeSingle<{ metadata: Record<string, unknown> | null }>();
    if (getErr) throw new Error(getErr.message);
    if (!existing) return jsonErr("task not found", 404);
    const metadata = { ...(existing.metadata ?? {}), archived: true };
    const { data, error } = await auth.sb
      .from("tasks")
      .update({ metadata })
      .eq("id", id)
      .select("*")
      .maybeSingle<Task>();
    if (error) throw new Error(error.message);
    return jsonOk({ ok: true, task: data });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
