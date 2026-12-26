// AUTHZ (T#######, intentional): session routes are authorized by the RPC ownership gate (may_schedule:
// project owner or admin), not by routines:write. routines:write is a PAT/MCP grant; a signed-in
// owner/admin already holds this power in the UI (same as the existing upsert/enable routes). The
// RPC writes the audit row for every change made here.
import { upsertScheduledTask } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

type Body = {
  id?: string;
  project_id?: string;
  title?: string;
  schedule_cron?: string;
  scheduled_action?: string;
  scheduled_workflow_template_id?: string;
  scheduled_context_project_id?: string;
  assignee_type?: string;
  assignee_id?: string;
  domain?: string;
};

/**
 * POST /cockpit/api/tasks/scheduled — task_scheduled_upsert.
 * No edge-layer authz (DoD-W4-API-003b): surfaces RPC not_authorized as 403.
 */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = (await readJson<Body>(request)) || {};
  try {
    const result = await upsertScheduledTask(auth.sb, body);
    return jsonOk(result);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const status = /not_authorized|no_actor|context_not_authorized/i.test(msg)
      ? 403
      : 400;
    return jsonErr(msg, status);
  }
}
