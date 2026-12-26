import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";
import { createServiceRoleClient } from "@/lib/supabase/serviceRole";
import { validateWorkflowInput } from "@/lib/workflowInputSchema";

/**
 * POST /cockpit/api/workflows/:id/trigger — declarative workflow trigger (API door).
 * Design: docs/designs/declarative-workflow-triggers.md Revision 2 (R3, M2, M7, L1).
 *
 * - :id is a template uuid OR slug.
 * - Workspace comes from the session (workspace_ids_for_user) + optional
 *   `x-workspace` header. A body `workspace_id` is refused (400).
 * - `input` is validated against the template's input_schema (TS mirror of the DB
 *   subset); the RPC re-validates authoritatively.
 * - Caller dedupe keys are namespaced `api:` (M7) so they can never pre-empt a
 *   DB-originated key.
 * - Owner|admin only (M9): `requireAdmin` gates the route, and the caller must hold
 *   owner|admin in the SPECIFIC target workspace (role re-checked below), because the
 *   enqueue runs with the service-role client.
 * - Membership is checked with the session client; the enqueue RPC is then called
 *   with the service-role client (p_workspace_id is a trusted-caller argument, R3),
 *   passing the session user as p_actor_user_id.
 */

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/;
const DEDUPE_MAX = 200;

type TriggerBody = {
  input?: unknown;
  dedupe_key?: unknown;
  workspace_id?: unknown;
};

type RpcResult = {
  ok?: boolean;
  error?: string;
  details?: unknown;
  [k: string]: unknown;
};

function failStatus(error: string | undefined): number {
  if (!error) return 400;
  if (/not_found|template_not_found/i.test(error)) return 404;
  if (/not_authorized|forbidden|not_member/i.test(error)) return 403;
  return 400;
}

export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const { id: rawId } = await ctx.params;
  const id = (rawId ?? "").trim();
  const isUuid = UUID_RE.test(id);
  if (!id || (!isUuid && !SLUG_RE.test(id))) {
    return jsonErr("id must be a template uuid or slug");
  }

  const body = (await readJson<TriggerBody>(request)) ?? {};
  if (body.workspace_id !== undefined) {
    return Response.json(
      { ok: false, error: "workspace_id_forbidden" },
      { status: 400 },
    );
  }
  const input = body.input === undefined ? {} : body.input;
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return jsonErr("input must be an object");
  }
  let dedupe_key: string | undefined;
  if (body.dedupe_key !== undefined && body.dedupe_key !== null) {
    if (
      typeof body.dedupe_key !== "string" ||
      !body.dedupe_key.trim() ||
      body.dedupe_key.length > DEDUPE_MAX
    ) {
      return jsonErr(`dedupe_key must be a non-empty string (≤${DEDUPE_MAX} chars)`);
    }
    dedupe_key = `api:${body.dedupe_key.trim()}`;
  }

  // ── workspace: membership via the session ───────────────────────────────
  const { data: wsRows, error: wsErr } = await auth.sb.rpc(
    "workspace_ids_for_user",
    { p_user_id: auth.user.id },
  );
  if (wsErr) return jsonErr(wsErr.message || "workspace lookup failed", 500);
  const memberOf = new Set<string>(
    (Array.isArray(wsRows) ? wsRows : [])
      .map((r: unknown) =>
        typeof r === "string"
          ? r
          : String((r as Record<string, unknown>)?.workspace_ids_for_user ?? ""),
      )
      .filter(Boolean),
  );
  const header = request.headers.get("x-workspace")?.trim() || "";
  let workspaceId: string;
  if (header) {
    if (!UUID_RE.test(header) || !memberOf.has(header.toLowerCase())) {
      return jsonErr("not a member of the requested workspace", 403);
    }
    workspaceId = header.toLowerCase();
  } else if (memberOf.size === 1) {
    workspaceId = [...memberOf][0]!;
  } else if (memberOf.size === 0) {
    return jsonErr("no workspace membership", 403);
  } else {
    return jsonErr("x-workspace header required (multiple workspaces)", 400);
  }

  // ── role: owner|admin IN THIS workspace (not merely in some workspace) ──
  const { data: roleRows, error: roleErr } = await auth.sb
    .from("workspace_members")
    .select("role")
    .eq("user_id", auth.user.id)
    .eq("workspace_id", workspaceId)
    .is("deactivated_at", null);
  if (roleErr) return jsonErr("workspace role lookup failed", 500);
  const isAdminHere = ((roleRows ?? []) as Array<{ role: string }>).some(
    (m) => m.role === "owner" || m.role === "admin",
  );
  if (!isAdminHere) return jsonErr("Admin access required", 403);

  const svc = createServiceRoleClient();

  // ── resolve template slug (uuid → slug), workspace-scoped ───────────────
  let slug = id;
  if (isUuid) {
    const { data: tpl, error: tErr } = await svc
      .from("workflow_templates")
      .select("slug, workspace_id")
      .eq("id", id)
      .eq("workspace_id", workspaceId)
      .limit(1)
      .maybeSingle();
    if (tErr) return jsonErr(tErr.message || "template lookup failed", 500);
    if (!tpl) return jsonErr("workflow template not found", 404);
    slug = String((tpl as { slug: string }).slug);
  }

  // ── describe (404 for foreign/unknown slug) + input validation ──────────
  const { data: desc, error: dErr } = await svc.rpc("workflow_trigger_describe", {
    p_template: slug,
    p_workspace_id: workspaceId,
  });
  if (dErr) return jsonErr(dErr.message || "describe failed", 500);
  const d = (desc ?? {}) as RpcResult & { input_schema?: unknown };
  if (!d.ok) {
    return jsonErr(
      String(d.error ?? "workflow template not found"),
      failStatus(d.error ?? "not_found"),
    );
  }
  const v = validateWorkflowInput(d.input_schema, input);
  if (!v.ok) {
    return Response.json(
      { ok: false, error: "input_invalid", details: v.errors },
      { status: 400 },
    );
  }

  // ── enqueue ─────────────────────────────────────────────────────────────
  const event: Record<string, unknown> = {
    trigger_source: "api",
    template: slug,
    input,
  };
  if (dedupe_key) event.dedupe_key = dedupe_key;

  const { data, error } = await svc.rpc("workflow_trigger_enqueue", {
    p_event: event,
    p_workspace_id: workspaceId,
    p_actor_user_id: auth.user.id,
  });
  if (error) return jsonErr(error.message || "enqueue failed", 500);
  const r = (data ?? {}) as RpcResult;
  if (!r.ok) {
    const err = String(r.error ?? "enqueue_failed");
    return Response.json(
      { ok: false, error: err, ...(r.details !== undefined ? { details: r.details } : {}) },
      { status: failStatus(err) },
    );
  }
  return jsonOk(r);
}
