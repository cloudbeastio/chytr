// AUTHZ (T#######, intentional): session routes are authorized by the RPC ownership gate (may_schedule:
// project owner or admin), not by routines:write. routines:write is a PAT/MCP grant; a signed-in
// owner/admin already holds this power in the UI (same as the existing upsert/enable routes). The
// RPC writes the audit row for every change made here.
import { disableScheduledTask } from "@/lib/cbmain";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/**
 * POST /cockpit/api/tasks/:id/schedule-disable — task_scheduled_disable (T#######).
 * Stops the underlying job. Ownership-gated at the RPC; surfaces not_authorized as 403.
 */
export async function POST(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    return jsonOk(await disableScheduledTask(auth.sb, id));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(msg, /not_authorized|no_actor/i.test(msg) ? 403 : 400);
  }
}
