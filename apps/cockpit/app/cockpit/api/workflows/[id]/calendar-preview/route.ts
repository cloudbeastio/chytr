import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { resolveWorkspaceId } from "@/lib/workflows";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** GET /cockpit/api/workflows/:id/calendar-preview — what a calendar workflow would do now. Creates nothing (T#######). */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const id = ((await ctx.params).id || "").trim();
  if (!UUID_RE.test(id)) return jsonErr("id required");
  try {
    const ws = await resolveWorkspaceId(auth.sb, auth.user.id, { templateId: id, header: request.headers.get("x-workspace") });
    if (!ws) return jsonErr("workspace not found", 404);
    const { data, error } = await auth.sb.rpc("calendar_brief_preview", { p_template_id: id, p_workspace_id: ws, p_actor_user_id: auth.user.id });
    if (error) return jsonErr(error.message, 400);
    const res = (data ?? {}) as { ok?: boolean; error?: string; message?: string };
    if (!res.ok) return jsonErr(res.message || res.error || "preview failed", res.error === "not_found" ? 404 : 400);
    return jsonOk({ ...res, ok: true });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
