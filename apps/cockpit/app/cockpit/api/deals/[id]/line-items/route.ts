import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { listDealLineItems, upsertDealLineItem } from "@/lib/products";

/** GET /cockpit/api/deals/:id/line-items */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const line_items = await listDealLineItems(auth.sb, id);
    return jsonOk({ ok: true, line_items });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

/**
 * POST /cockpit/api/deals/:id/line-items — add a line item.
 * Body: { product_id?, name, description?, quantity?, unit_amount?, sort_order? }.
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body = await readJson<{
    product_id?: string | null;
    name?: string;
    description?: string | null;
    quantity?: number;
    unit_amount?: unknown;
    sort_order?: number;
  }>(request);
  if (!body?.name) return jsonErr("name is required", 400);
  try {
    const line_item = await upsertDealLineItem(auth.sb, {
      dealId: id,
      productId: body.product_id,
      name: body.name,
      description: body.description,
      quantity: body.quantity,
      unitAmount: body.unit_amount,
      sortOrder: body.sort_order,
    });
    return jsonOk({ ok: true, line_item }, { status: 201 });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 400);
  }
}
