import { jsonErr, jsonOk, readJson } from "@/lib/api/http";
import { callRegistryRpc, refuseBodyWorkspace, requireRegistryCtx } from "@/lib/workflowTriggerServer";
import { isTemplateId } from "@/lib/workflowTrigger";

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const MAX_BYTES = 16 * 1024;

/** GET /cockpit/api/workflow-triggers?object= — trigger registry list. */
export async function GET(request: Request) {
  const ctx = await requireRegistryCtx(request);
  if (!ctx.ok) return ctx.response;
  const object = new URL(request.url).searchParams.get("object")?.trim() || null;
  const r = await callRegistryRpc(ctx, "workflow_trigger_list", {
    p_workspace_id: ctx.workspaceId,
    p_object: object,
    p_actor_user_id: ctx.auth.user.id,
  });
  if (!r.ok) return r.response;
  return jsonOk(r.data);
}

type SaveBody = {
  slug?: unknown;
  name?: unknown;
  trigger?: unknown;
  input_schema?: unknown;
  template_id?: unknown;
  workspace_id?: unknown;
};

/** POST /cockpit/api/workflow-triggers — save (upsert) a trigger. Server validates authoritatively. */
export async function POST(request: Request) {
  const ctx = await requireRegistryCtx(request);
  if (!ctx.ok) return ctx.response;
  const body = await readJson<SaveBody>(request);
  if (!body) return jsonErr("body required");
  const refused = refuseBodyWorkspace(body as Record<string, unknown>);
  if (refused) return refused;

  const slug = typeof body.slug === "string" ? body.slug.trim() : "";
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!SLUG_RE.test(slug)) return jsonErr("slug must be lowercase letters, digits, - or _");
  if (!name) return jsonErr("name required");
  if (!body.trigger || typeof body.trigger !== "object" || Array.isArray(body.trigger)) {
    return jsonErr("trigger must be an object");
  }
  if (JSON.stringify(body).length > MAX_BYTES) return jsonErr("payload too large");
  let templateId: string | null = null;
  if (body.template_id != null) {
    if (typeof body.template_id !== "string" || !isTemplateId(body.template_id)) {
      return jsonErr("template_id must be a uuid");
    }
    templateId = body.template_id.trim();
  }
  if (
    body.input_schema != null &&
    (typeof body.input_schema !== "object" || Array.isArray(body.input_schema))
  ) {
    return jsonErr("input_schema must be an object");
  }

  const r = await callRegistryRpc(ctx, "workflow_trigger_upsert", {
    p_workspace_id: ctx.workspaceId,
    p_slug: slug,
    p_name: name,
    p_trigger: body.trigger,
    p_input_schema: body.input_schema ?? null,
    p_template_id: templateId,
    p_actor_user_id: ctx.auth.user.id,
  });
  if (!r.ok) return r.response;
  return jsonOk(r.data);
}
