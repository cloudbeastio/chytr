import { jsonErr, jsonOk } from "@/lib/api/http";
import { callRegistryRpc, requireRegistryCtx } from "@/lib/workflowTriggerServer";
import { isTemplateId } from "@/lib/workflowTrigger";

const STATUSES = ["started", "shadow_match", "skipped", "failed"];

/** GET /cockpit/api/workflow-triggers/:id/events?status=&limit= */
export async function GET(request: Request, c: { params: Promise<{ id: string }> }) {
  const ctx = await requireRegistryCtx(request);
  if (!ctx.ok) return ctx.response;
  const { id } = await c.params;
  if (!isTemplateId(id)) return jsonErr("id must be a template uuid");
  const sp = new URL(request.url).searchParams;
  const status = sp.get("status")?.trim() || null;
  if (status && !STATUSES.includes(status)) return jsonErr("unknown status");
  const limit = Math.min(200, Math.max(1, Number(sp.get("limit")) || 50));
  const r = await callRegistryRpc(ctx, "workflow_trigger_events_list", {
    p_workspace_id: ctx.workspaceId,
    p_template_id: id.trim(),
    p_status: status,
    p_limit: limit,
  });
  if (!r.ok) return r.response;
  return jsonOk(r.data);
}
