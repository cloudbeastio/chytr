import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { linkCampaignProduct, listCampaignProducts } from "@/lib/products";

/** GET /cockpit/api/campaigns/:id/products */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const products = await listCampaignProducts(auth.sb, id);
    return jsonOk({ ok: true, products });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

/** POST /cockpit/api/campaigns/:id/products — { product_id } — link a product. */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body = await readJson<{ product_id?: string }>(request);
  const productId = String(body?.product_id || "").trim();
  if (!productId) return jsonErr("product_id is required", 400);
  try {
    const result = await linkCampaignProduct(auth.sb, auth.user.id, id, productId);
    return jsonOk({ ok: true, ...result });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 400);
  }
}
