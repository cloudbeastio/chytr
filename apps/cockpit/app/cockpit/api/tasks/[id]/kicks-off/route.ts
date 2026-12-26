import { jsonOk, requireUser } from "@/lib/api/http";

/**
 * GET /cockpit/api/tasks/:id/kicks-off — what closing this task starts
 * (`task_kicks_off`, T#######). Degrades to an empty list on any rpc error so
 * the Close confirm never blocks on it.
 */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const { data, error } = await auth.sb.rpc("task_kicks_off", { p_task_id: id });
    if (error) return jsonOk({ ok: true, kicks_off: [] });
    return jsonOk({ ok: true, kicks_off: Array.isArray(data) ? data : [] });
  } catch {
    return jsonOk({ ok: true, kicks_off: [] });
  }
}
