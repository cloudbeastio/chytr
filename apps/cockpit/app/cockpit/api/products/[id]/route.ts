import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { getProduct, updateProduct } from "@/lib/products";

/** GET /cockpit/api/products/:id — id or slug. */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const product = await getProduct(auth.sb, id);
    if (!product) return jsonErr("not found", 404);
    return jsonOk({ ok: true, product });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

/**
 * PATCH /cockpit/api/products/:id — direct field write (no approval card;
 * see lib/products.ts header). Body: any of { name, slug, description,
 * product_line, status, list_price, pricing_model, url }.
 */
export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body = await readJson<{
    name?: string;
    slug?: string;
    description?: string | null;
    product_line?: string | null;
    status?: string;
    list_price?: unknown;
    pricing_model?: string | null;
    url?: string | null;
  }>(request);
  if (!body) return jsonErr("JSON body required", 400);
  try {
    const product = await updateProduct(auth.sb, id, {
      name: body.name,
      slug: body.slug,
      description: body.description,
      productLine: body.product_line,
      status: body.status,
      listPrice: body.list_price,
      pricingModel: body.pricing_model,
      url: body.url,
    });
    return jsonOk({ ok: true, product });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 400);
  }
}
