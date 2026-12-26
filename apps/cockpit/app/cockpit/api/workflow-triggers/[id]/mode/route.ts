import { jsonErr, jsonOk, readJson } from "@/lib/api/http";
import { callRegistryRpc, refuseBodyWorkspace, requireRegistryCtx } from "@/lib/workflowTriggerServer";
import { isRegistryMode, isTemplateId } from "@/lib/workflowTrigger";

/**
 * POST /cockpit/api/workflow-triggers/:id/mode {mode:'shadow_match'|'live'}.
 * live for a session user returns {ok:true, pending_approval, approval_id, template}
 * and does not flip trigger_mode. That is success, not an error.
 * shadow_match applies immediately. activities / pgflow live refusals stay errors.
 */
export async function POST(request: Request, c: { params: Promise<{ id: string }> }) {
  const ctx = await requireRegistryCtx(request);
  if (!ctx.ok) return ctx.response;
  const { id } = await c.params;
  if (!isTemplateId(id)) return jsonErr("id must be a template uuid");
  const body = await readJson<{ mode?: unknown; workspace_id?: unknown }>(request);
  if (!body) return jsonErr("body required");
  const refused = refuseBodyWorkspace(body as Record<string, unknown>);
  if (refused) return refused;
  if (!isRegistryMode(body.mode)) return jsonErr("mode must be shadow_match or live");
  const r = await callRegistryRpc(ctx, "workflow_trigger_set_state", {
    p_template_id: id.trim(),
    p_workspace_id: ctx.workspaceId,
    p_mode: body.mode,
    p_enabled: null,
    p_actor_user_id: ctx.auth.user.id,
  });
  if (!r.ok) return r.response;
  // pending_approval + approval_id pass through; trigger_mode in template is unchanged.
  return jsonOk(r.data);
}
