import { jsonErr, jsonOk, readJson } from "@/lib/api/http";
import { callRegistryRpc, refuseBodyWorkspace, requireRegistryCtx } from "@/lib/workflowTriggerServer";
import { isTemplateId } from "@/lib/workflowTrigger";

const OPS = ["insert", "update"];

/** POST /cockpit/api/workflow-triggers/:id/test {row_id, old?, op?} — evaluate only, never executes. */
export async function POST(request: Request, c: { params: Promise<{ id: string }> }) {
  const ctx = await requireRegistryCtx(request);
  if (!ctx.ok) return ctx.response;
  const { id } = await c.params;
  if (!isTemplateId(id)) return jsonErr("id must be a template uuid");
  const body = await readJson<{
    row_id?: unknown;
    old?: unknown;
    op?: unknown;
    workspace_id?: unknown;
  }>(request);
  if (!body) return jsonErr("body required");
  const refused = refuseBodyWorkspace(body as Record<string, unknown>);
  if (refused) return refused;
  if (typeof body.row_id !== "string" || !body.row_id.trim()) {
    return jsonErr("row_id required");
  }
  if (body.old != null && (typeof body.old !== "object" || Array.isArray(body.old))) {
    return jsonErr("old must be a JSON object");
  }
  if (body.old != null && JSON.stringify(body.old).length > 16 * 1024) {
    return jsonErr("old too large");
  }
  const op = body.op == null ? "update" : String(body.op);
  if (!OPS.includes(op)) return jsonErr("op must be insert or update");
  const r = await callRegistryRpc(ctx, "workflow_trigger_test", {
    p_workspace_id: ctx.workspaceId,
    p_template_id: id.trim(),
    p_row_id: body.row_id.trim(),
    p_old: body.old ?? null,
    p_op: op,
  });
  if (!r.ok) return r.response;
  return jsonOk(r.data);
}
