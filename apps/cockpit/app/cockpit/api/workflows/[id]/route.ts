import { NextResponse } from "next/server";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import {
  getWorkflowTemplate,
  mergeFilterMetadata,
  resolveWorkspaceId,
  stepsToRpc,
  upsertWorkflowTemplate,
  validateTrigger,
  writeTriggerColumns,
  type WorkflowActivityFilter,
  type WorkflowTemplateStep,
} from "@/lib/workflows";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type PatchBody = {
  name?: string;
  description?: string | null;
  enabled?: boolean;
  status?: string;
  filter?: WorkflowActivityFilter | null;
  client_key?: string | null;
  steps?: WorkflowTemplateStep[];
  trigger?: Record<string, unknown> | null;
  input_schema?: Record<string, unknown> | null;
  engine?: string;
  flow_slug?: string | null;
};

function rpcStatus(msg: string): number {
  if (/not_authorized|no_actor/i.test(msg)) return 403;
  if (/not found/i.test(msg)) return 404;
  return 400;
}

/** GET /cockpit/api/workflows/:id — template + steps + typed filter. */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!id?.trim() || !UUID_RE.test(id.trim())) return jsonErr("id required");
  try {
    const detail = await getWorkflowTemplate(auth.sb, id.trim());
    return jsonOk({ ok: true, ...detail });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(msg, rpcStatus(msg));
  }
}

/**
 * PATCH /cockpit/api/workflows/:id — workflow_template_upsert.
 * DB remains SoT; retarget still demotes to draft (RPC).
 */
export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!id?.trim() || !UUID_RE.test(id.trim())) return jsonErr("id required");
  const body = await readJson<PatchBody>(request);
  if (!body) return jsonErr("body required");

  try {
    const current = await getWorkflowTemplate(auth.sb, id.trim());
    const name = (body.name ?? current.template.name).trim();
    if (!name) return jsonErr("name required");
    if (body.steps && body.steps.length === 0) {
      return jsonErr("at least one step required");
    }
    const metadata = { ...(
      body.filter !== undefined
        ? mergeFilterMetadata(current.template.metadata, body.filter)
        : current.template.metadata ?? {}
    ) };
    if (body.client_key !== undefined) {
      if (body.client_key && body.client_key.trim()) {
        metadata.client_key = body.client_key.trim();
      } else {
        delete metadata.client_key;
      }
    }

    const touchesTrigger =
      body.trigger !== undefined ||
      body.input_schema !== undefined ||
      body.engine !== undefined ||
      body.flow_slug !== undefined;
    const engine =
      body.engine !== undefined
        ? body.engine === "pgflow"
          ? "pgflow"
          : "classic"
        : current.template.engine === "pgflow"
          ? "pgflow"
          : "classic";
    const flow_slug =
      engine === "pgflow"
        ? (body.flow_slug !== undefined
            ? body.flow_slug?.trim() || null
            : current.template.flow_slug ?? null)
        : null;
    const trigger =
      body.trigger !== undefined ? body.trigger : current.template.trigger ?? null;
    const input_schema =
      body.input_schema !== undefined
        ? body.input_schema
        : current.template.input_schema ?? null;
    // Validate on every trigger edit AND on activation (status -> active).
    const activating = (body.status ?? current.template.status) === "active";
    if (touchesTrigger || (activating && (trigger || input_schema))) {
      const ws = await resolveWorkspaceId(auth.sb, auth.user.id, {
        templateId: current.template.id,
        header: request.headers.get("x-workspace"),
      });
      if (!ws) return jsonErr("workspace not found", 403);
      const v = await validateTrigger(auth.sb, {
        trigger,
        input_schema,
        workspace_id: ws,
        engine,
        flow_slug,
        template_id: current.template.id,
      });
      if (!v.ok) {
        return NextResponse.json(
          { ok: false, error: "trigger_invalid", errors: v.errors },
          { status: 400 },
        );
      }
    }

    const result = await upsertWorkflowTemplate(auth.sb, {
      slug: current.template.slug,
      name,
      project_id: current.template.project_id,
      id: current.template.id,
      description:
        body.description !== undefined
          ? body.description
          : current.template.description,
      enabled:
        body.enabled !== undefined ? body.enabled : current.template.enabled,
      status: body.status ?? current.template.status,
      metadata,
      steps: body.steps ? stepsToRpc(body.steps) : null,
      actor_user_id: auth.user.id,
    });
    if (touchesTrigger) {
      await writeTriggerColumns(auth.sb, current.template.id, {
        trigger,
        input_schema,
        engine,
        flow_slug,
      });
    }
    return jsonOk({ ok: true, ...result });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(msg, rpcStatus(msg));
  }
}
