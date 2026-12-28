import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/**
 * GET /cockpit/api/tasks/[id]/source — T#######.
 *
 * What the task was created from, as one shape for every source type:
 * `{ source_type, record_type, record_id, display_name, occurred_at, open }`,
 * or `source: null` when it is unknown or that source type is not wired up.
 * Resolved by `public.task_source_get` with the caller's JWT; the RPC answers
 * only for a task the caller can already read (and null otherwise).
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!id) return jsonErr("id required", 400);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return jsonOk({ ok: true, source: null });
  }

  try {
    const { data, error } = await auth.sb.rpc("task_source_get", { p_task_id: id });
    if (error) throw new Error(error.message);
    return jsonOk({ ok: true, source: data ?? null });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
