import { listApprovalsForTask } from "@/lib/approvalsByDesk";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/** GET /cockpit/api/tasks/:id/approvals — every approval linked to the task,
 * any type/status, newest first (T#######). RLS applies. */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return jsonErr("invalid task id", 400);
  try {
    const approvals = await listApprovalsForTask(auth.sb, id);
    return jsonOk({ ok: true, approvals });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
