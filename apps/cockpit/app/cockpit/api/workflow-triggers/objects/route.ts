import { jsonOk } from "@/lib/api/http";
import { callRegistryRpc, requireRegistryCtx } from "@/lib/workflowTriggerServer";

/** GET /cockpit/api/workflow-triggers/objects — objects/columns a trigger may watch. */
export async function GET(request: Request) {
  const ctx = await requireRegistryCtx(request);
  if (!ctx.ok) return ctx.response;
  const r = await callRegistryRpc(ctx, "workflow_trigger_objects_list", {
    p_workspace_id: ctx.workspaceId,
  });
  if (!r.ok) return r.response;
  return jsonOk(r.data);
}
