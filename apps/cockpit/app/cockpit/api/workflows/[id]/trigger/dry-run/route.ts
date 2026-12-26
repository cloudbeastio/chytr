import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { resolveWorkspaceId } from "@/lib/workflows";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/;
const MAX_SAMPLE_BYTES = 16 * 1024;

/**
 * POST /cockpit/api/workflows/:id/trigger/dry-run — evaluate the SAVED trigger
 * against a sample row via RPC workflow_trigger_dry_run. Never enqueues.
 * `:id` is a template uuid or slug (design Rev 2 L1).
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id: rawId } = await ctx.params;
  const id = (rawId || "").trim();
  if (!UUID_RE.test(id) && !SLUG_RE.test(id)) return jsonErr("id required");

  const body = await readJson<{ sample_row?: unknown; workspace_id?: unknown }>(
    request,
  );
  if (!body) return jsonErr("body required");
  // Tenant is never client-supplied (design §7.1).
  if ("workspace_id" in body) return jsonErr("workspace_id_forbidden");
  const sample = body.sample_row;
  if (!sample || typeof sample !== "object" || Array.isArray(sample)) {
    return jsonErr("sample_row must be a JSON object");
  }
  if (JSON.stringify(sample).length > MAX_SAMPLE_BYTES) {
    return jsonErr("sample_row too large");
  }

  try {
    const ws = await resolveWorkspaceId(auth.sb, auth.user.id, {
      header: request.headers.get("x-workspace"),
    });
    if (!ws) return jsonErr("workspace not found", 404);

    const { data, error } = await auth.sb.rpc("workflow_trigger_dry_run", {
      // uuid or slug: the RPC resolves it inside p_workspace_id (no RLS-side cross-workspace lookup).
      p_template: id,
      p_workspace_id: ws,
      p_sample_row: sample,
    });
    if (error) {
      const status = /not found/i.test(error.message) ? 404 : 400;
      return jsonErr(error.message, status);
    }
    return jsonOk({ ok: true, ...((data ?? {}) as Record<string, unknown>) });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
