import { jsonErr, jsonOk } from "@/lib/api/http";
import { callRegistryRpc, requireRegistryCtx } from "@/lib/workflowTriggerServer";
import { isTemplateId } from "@/lib/workflowTrigger";

/** GET /cockpit/api/workflow-triggers/:id/toggles?limit= (on/off + mode change audit). */
export async function GET(request: Request, c: { params: Promise<{ id: string }> }) {
  const ctx = await requireRegistryCtx(request);
  if (!ctx.ok) return ctx.response;
  const { id } = await c.params;
  if (!isTemplateId(id)) return jsonErr("id must be a template uuid");
  const sp = new URL(request.url).searchParams;
  const limit = Math.min(500, Math.max(1, Number(sp.get("limit")) || 50));
  const r = await callRegistryRpc(ctx, "workflow_trigger_toggles_list", {
    p_workspace_id: ctx.workspaceId,
    p_template_id: id.trim(),
    p_limit: limit,
    p_actor_user_id: ctx.auth.user.id,
  });
  if (!r.ok) return r.response;
  return jsonOk(r.data);
}
