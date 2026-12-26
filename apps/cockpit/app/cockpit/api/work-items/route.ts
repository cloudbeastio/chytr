import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

type RepoBranch = { repo_full_name: string; branch: string };

type WorkItemRow = {
  id: string;
  kind: string;
  ref: string;
  status: string;
  claimed_by: string | null;
  claimed_at: string | null;
  last_heartbeat_at: string | null;
  lease_ttl_minutes: number | null;
  run_id: string | null;
  gap_type: string | null;
  result: Record<string, unknown> | null;
  error: string | null;
  session_url: string | null;
  session_kind: string | null;
  branch: string | null;
  repo_branches: RepoBranch[] | null;
  created_at: string | null;
  updated_at: string | null;
  /** Display/reference only — e.g. "W#######". NEVER a foreign key. */
  short_id?: string | null;
  /** Desk (project) of the task bound to this work item, via tasks.work_item_id.
   * null when no task is bound — ops.work_items.project_id is not exposed by
   * work_items_list and `ops` is not a PostgREST schema. */
  project_id?: string | null;
};

/**
 * GET /cockpit/api/work-items — the work-item ledger (ops.work_items) via the
 * work_items_list SECURITY DEFINER RPC. Optional ?status= exact filter, ?limit=.
 */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const statusParam = url.searchParams.get("status");
  const limitParam = Number(url.searchParams.get("limit"));
  const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 1000) : 200;

  try {
    const { data, error } = await auth.sb.rpc("work_items_list", {
      p_limit: limit,
      p_status: statusParam && statusParam.trim() ? statusParam.trim() : null,
    });
    if (error) throw new Error(error.message);
    const items = (data ?? []) as WorkItemRow[];
    // Attach project_id through the bound task (public.tasks.work_item_id).
    const projectByWi = new Map<string, string | null>();
    const ids = items.map((i) => i.id);
    for (let i = 0; i < ids.length; i += 150) {
      const { data: trows } = await auth.sb
        .from("tasks")
        .select("work_item_id, project_id")
        .in("work_item_id", ids.slice(i, i + 150));
      for (const t of (trows ?? []) as { work_item_id: string; project_id: string | null }[]) {
        if (!projectByWi.has(t.work_item_id)) projectByWi.set(t.work_item_id, t.project_id);
      }
    }
    return jsonOk({
      ok: true,
      items: items.map((i) => ({ ...i, project_id: projectByWi.get(i.id) ?? null })),
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
