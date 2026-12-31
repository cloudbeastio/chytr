import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { isUuid } from "@/lib/campaignMembersAdd";

/**
 * POST /cockpit/api/campaigns/:id/sending-list/check — compare the members with the Resend segment. Read-only in
 * Resend. The answer arrives in `check` of GET ../sending-list.
 */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!isUuid(id)) return jsonErr("campaign id required", 400);
  const { data, error } = await auth.sb.rpc("newsletter_list_check_request", { p_campaign_id: id });
  if (error) return jsonErr(error.message, error.code === "42501" ? 403 : error.code === "22023" ? 400 : 500);
  return jsonOk(data as object);
}
