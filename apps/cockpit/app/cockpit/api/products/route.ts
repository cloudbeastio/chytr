import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { createProduct, listProducts } from "@/lib/products";

/** GET /cockpit/api/products?status=&product_line=&q= */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const url = new URL(request.url);
    const products = await listProducts(auth.sb, {
      status: url.searchParams.get("status") || undefined,
      productLine: url.searchParams.get("product_line") || undefined,
      q: url.searchParams.get("q") || undefined,
    });
    return jsonOk({ ok: true, products, count: products.length });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

/**
 * POST /cockpit/api/products — create a product directly (no approval card).
 * the operator's own Cockpit session is the trusted human path the draft-first
 * governance in the migration exists to gate AGENTS in front of — see
 * lib/products.ts header. Body: { name, slug?, description?, product_line?,
 * status?, list_price?, pricing_model?, url? }.
 */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<{
    name?: string;
    slug?: string;
    description?: string;
    product_line?: string;
    status?: string;
    list_price?: unknown;
    pricing_model?: string;
    url?: string;
  }>(request);
  if (!body?.name) return jsonErr("name is required", 400);
  try {
    const product = await createProduct(auth.sb, auth.user.id, {
      name: body.name,
      slug: body.slug,
      description: body.description,
      productLine: body.product_line,
      status: body.status,
      listPrice: body.list_price,
      pricingModel: body.pricing_model,
      url: body.url,
    });
    return jsonOk({ ok: true, product }, { status: 201 });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 400);
  }
}
