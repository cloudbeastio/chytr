import { NextResponse } from "next/server";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { slugFromName } from "@/lib/workflowSetup";
import {
  defaultCreateTaskStep,
  listTaskTags,
  listWorkflowTemplates,
  mergeFilterMetadata,
  resolveWorkspaceId,
  stepsToRpc,
  upsertWorkflowTemplate,
  validateTrigger,
  writeTriggerColumns,
  type WorkflowActivityFilter,
  type WorkflowTemplateStep,
} from "@/lib/workflows";

/** GET /cockpit/api/workflows — all templates the session can see (RLS). */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const [templates, task_tags] = await Promise.all([
      listWorkflowTemplates(auth.sb),
      listTaskTags(auth.sb),
    ]);
    return jsonOk({ ok: true, templates, task_tags });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

type CreateBody = {
  slug?: string;
  name?: string;
  project_id?: string;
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

const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/;

function rpcStatus(msg: string): number {
  if (/not_authorized|no_actor/i.test(msg)) return 403;
  return 400;
}

/** POST /cockpit/api/workflows — create draft template via upsert RPC. */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = (await readJson<CreateBody>(request)) || {};
  const name = String(body.name ?? "").trim();
  const slug = String(body.slug ?? "").trim() || slugFromName(name);
  const project_id = String(body.project_id ?? "").trim();
  if (!slug || !SLUG_RE.test(slug)) {
    return jsonErr("slug must match [a-z0-9][a-z0-9_-]*");
  }
  if (!name) return jsonErr("name required");
  if (!project_id) return jsonErr("project_id required");

  const steps = stepsToRpc(
    (body.steps ?? []).length ? body.steps! : [defaultCreateTaskStep(1)],
  );

  const engine = body.engine === "pgflow" ? "pgflow" : "classic";
  const flow_slug = engine === "pgflow" ? (body.flow_slug?.trim() || null) : null;
  const hasTrigger =
    body.trigger != null || body.input_schema != null || engine !== "classic";

  try {
    if (hasTrigger) {
      const ws = await resolveWorkspaceId(auth.sb, auth.user.id, {
        header: request.headers.get("x-workspace"),
      });
      if (!ws) return jsonErr("workspace not found", 403);
      const v = await validateTrigger(auth.sb, {
        trigger: body.trigger ?? null,
        input_schema: body.input_schema ?? null,
        workspace_id: ws,
        engine,
        flow_slug,
      });
      if (!v.ok) {
        return NextResponse.json(
          { ok: false, error: "trigger_invalid", errors: v.errors },
          { status: 400 },
        );
      }
    }
    const result = await upsertWorkflowTemplate(auth.sb, {
      slug,
      name,
      project_id,
      description: body.description ?? null,
      enabled: body.enabled ?? true,
      status: body.status ?? "draft",
      metadata: (() => {
        const meta = mergeFilterMetadata({}, body.filter ?? null);
        const key = body.client_key?.trim();
        if (key) meta.client_key = key;
        return meta;
      })(),
      steps,
      actor_user_id: auth.user.id,
    });
    const newId = (result as { template?: { id?: string } }).template?.id;
    if (newId && (hasTrigger || body.trigger === null)) {
      await writeTriggerColumns(auth.sb, newId, {
        trigger: body.trigger ?? null,
        input_schema: body.input_schema ?? null,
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
