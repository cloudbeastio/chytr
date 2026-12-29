import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { isUuid } from "@/lib/campaignMembersAdd";
import { PICKER_LIMIT, searchCampaignOptions } from "@/lib/campaignMemberSearch";
import { parseSearchQ } from "@/lib/mirrorListSearch";

/**
 * GET /cockpit/api/contacts/:id/campaign-options?q= — campaigns this contact
 * can be added to (T#######). Archived and completed campaigns are hidden;
 * each option carries the contact's current `member_status` on it (null when
 * not a member) and whether it feeds a newsletter segment.
 */
export async function GET(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!isUuid(id)) return jsonErr("contact id required", 400);
  const q = parseSearchQ(new URL(request.url));
  try {
    const campaigns = await searchCampaignOptions(auth.sb, id, q);
    return jsonOk({ ok: true, campaigns, q, limit: PICKER_LIMIT });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
