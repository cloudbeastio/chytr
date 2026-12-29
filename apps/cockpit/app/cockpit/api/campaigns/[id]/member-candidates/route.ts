import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { isUuid } from "@/lib/campaignMembersAdd";
import { PICKER_LIMIT, searchContactCandidates } from "@/lib/campaignMemberSearch";
import { parseSearchQ } from "@/lib/mirrorListSearch";

/**
 * GET /cockpit/api/campaigns/:id/member-candidates?q= — contacts to add to
 * this campaign by hand (T#######). Matches name, email, slug or company;
 * canonical contacts only; each hit carries its company name and its current
 * status on this campaign (`member_status`, null when not a member).
 */
export async function GET(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!isUuid(id)) return jsonErr("campaign id required", 400);
  const q = parseSearchQ(new URL(request.url));
  if (q.length < 2) {
    return jsonOk({ ok: true, contacts: [], q, limit: PICKER_LIMIT });
  }
  try {
    const contacts = await searchContactCandidates(auth.sb, id, q);
    return jsonOk({ ok: true, contacts, q, limit: PICKER_LIMIT });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
