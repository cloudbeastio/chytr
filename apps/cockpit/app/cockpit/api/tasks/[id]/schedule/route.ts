// AUTHZ (T#######, intentional): session routes are authorized by the RPC ownership gate (may_schedule:
// project owner or admin), not by routines:write. routines:write is a PAT/MCP grant; a signed-in
// owner/admin already holds this power in the UI (same as the existing upsert/enable routes). The
// RPC writes the audit row for every change made here.
import { deleteScheduledTask, updateScheduledTask } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

function status(msg: string): number {
  if (/not_authorized|no_actor|context_not_authorized/i.test(msg)) return 403;
  if (/not_found|not_scheduled/i.test(msg)) return 404;
  return 400;
}

/** PATCH /cockpit/api/tasks/:id/schedule — task_scheduled_update (partial edit; T#######). */
export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body = (await readJson<Record<string, unknown>>(request)) || {};
  try {
    return jsonOk(await updateScheduledTask(auth.sb, id, body));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(msg, status(msg));
  }
}

/** DELETE /cockpit/api/tasks/:id/schedule — task_scheduled_delete (soft delete). */
export async function DELETE(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    return jsonOk(await deleteScheduledTask(auth.sb, id));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(msg, status(msg));
  }
}
