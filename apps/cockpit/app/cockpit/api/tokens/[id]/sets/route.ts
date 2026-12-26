import { setApiTokenPermissionSets } from "@/lib/permissionSets";
import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";

type Ctx = { params: Promise<{ id: string }> };
type Body = { setIds?: string[] };

/** POST /cockpit/api/tokens/:id/sets — replace permission set membership. */
export async function POST(request: Request, ctx: Ctx) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!id) return jsonErr("id required");
  const body = await readJson<Body>(request);
  const setIds = Array.isArray(body?.setIds)
    ? body!.setIds!.filter((s): s is string => typeof s === "string")
    : [];
  try {
    const scopes = await setApiTokenPermissionSets(auth.sb, id, setIds);
    return jsonOk({ ok: true, scopes });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(msg, /pat scope cap|pat admin set|permission denied/i.test(msg) ? 403 : 400);
  }
}
