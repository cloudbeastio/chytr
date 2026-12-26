import { jsonErr, jsonOk, readJson } from "@/lib/api/http";
import { callRegistryRpc, refuseBodyWorkspace, requireRegistryCtx } from "@/lib/workflowTriggerServer";
import { isTemplateId } from "@/lib/workflowTrigger";

/** POST /cockpit/api/workflow-triggers/:id/enabled {enabled:boolean}. */
export async function POST(request: Request, c: { params: Promise<{ id: string }> }) {
  const ctx = await requireRegistryCtx(request);
  if (!ctx.ok) return ctx.response;
  const { id } = await c.params;
  if (!isTemplateId(id)) return jsonErr("id must be a template uuid");
  const body = await readJson<{ enabled?: unknown; workspace_id?: unknown }>(request);
  if (!body) return jsonErr("body required");
  const refused = refuseBodyWorkspace(body as Record<string, unknown>);
  if (refused) return refused;
  if (typeof body.enabled !== "boolean") return jsonErr("enabled must be boolean");
  const r = await callRegistryRpc(ctx, "workflow_trigger_set_state", {
    p_template_id: id.trim(),
    p_workspace_id: ctx.workspaceId,
    p_enabled: body.enabled,
    p_mode: null,
    p_actor_user_id: ctx.auth.user.id,
  });
  if (!r.ok) return r.response;
  return jsonOk(r.data);
}
