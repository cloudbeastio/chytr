import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { deleteDealLineItem, upsertDealLineItem } from "@/lib/products";

/**
 * PATCH /cockpit/api/deals/:id/line-items/:itemId — edit an existing line
 * item. Body: any of { product_id, name, description, quantity, unit_amount,
 * sort_order }.
 */
export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ id: string; itemId: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id, itemId } = await ctx.params;
  const body = await readJson<{
    product_id?: string | null;
    name?: string;
    description?: string | null;
    quantity?: number;
    unit_amount?: unknown;
    sort_order?: number;
  }>(request);
  if (!body) return jsonErr("JSON body required", 400);
  if (!body.name) return jsonErr("name is required", 400);
  try {
    const line_item = await upsertDealLineItem(auth.sb, {
      id: itemId,
      dealId: id,
      productId: body.product_id,
      name: body.name,
      description: body.description,
      quantity: body.quantity,
      unitAmount: body.unit_amount,
      sortOrder: body.sort_order,
    });
    return jsonOk({ ok: true, line_item });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 400);
  }
}

/** DELETE /cockpit/api/deals/:id/line-items/:itemId */
export async function DELETE(
  _request: Request,
  ctx: { params: Promise<{ id: string; itemId: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id, itemId } = await ctx.params;
  try {
    await deleteDealLineItem(auth.sb, id, itemId);
    return jsonOk({ ok: true });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 400);
  }
}
