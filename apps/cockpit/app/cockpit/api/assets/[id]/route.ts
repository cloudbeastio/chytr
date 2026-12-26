import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { getAsset, setAssetBrand } from "@/lib/marketingAssets";

/** GET /cockpit/api/assets/:id — identity + full version history (id or slug). */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const result = await getAsset(auth.sb, auth.user.id, id);
    if (!result) return jsonErr("not found", 404);
    return jsonOk({ ok: true, ...result });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

/** PATCH /cockpit/api/assets/:id — { brand_id: uuid | null } (asset id, not slug). */
export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const body = (await request.json().catch(() => null)) as { brand_id?: string | null } | null;
    if (!body || !("brand_id" in body)) return jsonErr("brand_id is required (uuid or null)");
    const asset = await setAssetBrand(auth.sb, auth.user.id, id, body.brand_id || null);
    return jsonOk({ ok: true, asset });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
