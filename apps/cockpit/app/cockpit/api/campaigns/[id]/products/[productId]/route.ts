import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { unlinkCampaignProduct } from "@/lib/products";

/** DELETE /cockpit/api/campaigns/:id/products/:productId — unlink. */
export async function DELETE(
  _request: Request,
  ctx: { params: Promise<{ id: string; productId: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id, productId } = await ctx.params;
  try {
    await unlinkCampaignProduct(auth.sb, id, productId);
    return jsonOk({ ok: true });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 400);
  }
}
