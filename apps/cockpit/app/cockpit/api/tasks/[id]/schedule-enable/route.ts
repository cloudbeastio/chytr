// AUTHZ (T#######, intentional): session routes are authorized by the RPC ownership gate (may_schedule:
// project owner or admin), not by routines:write. routines:write is a PAT/MCP grant; a signed-in
// owner/admin already holds this power in the UI (same as the existing upsert/enable routes). The
// RPC writes the audit row for every change made here.
import { enableScheduledTask } from "@/lib/cbmain";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/**
 * POST /cockpit/api/tasks/:id/schedule-enable — task_scheduled_enable.
 * Ownership-gated at the RPC (DoD-W4-API-003 / G8) — no admin gate here.
 */
export async function POST(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const result = await enableScheduledTask(auth.sb, id);
    return jsonOk(result);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const status = /not_authorized|no_actor|context_not_authorized/i.test(msg)
      ? 403
      : 400;
    return jsonErr(msg, status);
  }
}
