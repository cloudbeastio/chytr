import { jsonErr, jsonOk, readJson, requireAdmin, requireUser } from "@/lib/api/http";
import { isUuid } from "@/lib/campaignMembersAdd";

type Ctx = { params: Promise<{ id: string }> };
type RpcError = { code?: string; message: string };

const fail = (e: RpcError) =>
  jsonErr(e.message, e.code === "42501" ? 403 : e.code === "22023" ? 400 : 500);

/** GET /cockpit/api/campaigns/:id/sending-list — each member's place on the Resend segment, and totals. */
export async function GET(_req: Request, { params }: Ctx) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!isUuid(id)) return jsonErr("campaign id required", 400);
  const { data, error } = await auth.sb.rpc("newsletter_list_status", { p_campaign_id: id });
  if (error) return fail(error);
  return jsonOk(data as object);
}

/**
 * POST — queue chosen members for the segment. Body { member_ids, override_ids? }. The database checks that a
 * signed-in person asks, skips anyone without a usable email, disqualified or opted out, and answers per member.
 */
export async function POST(request: Request, { params }: Ctx) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const body = await readJson<{ member_ids?: unknown; override_ids?: unknown }>(request);
  const ids = Array.isArray(body?.member_ids) ? body.member_ids.filter(isUuid) : [];
  const overrides = Array.isArray(body?.override_ids) ? body.override_ids.filter(isUuid) : [];
  if (!isUuid(id) || ids.length === 0) return jsonErr("campaign id and member_ids required", 400);
  const { data, error } = await auth.sb.rpc("newsletter_list_add", {
    p_campaign_id: id,
    p_member_ids: ids,
    p_override_ids: overrides,
  });
  if (error) return fail(error);
  return jsonOk(data as object);
}

/** PATCH — save the campaign's Resend segment id (admin). Body { segment_id }. */
export async function PATCH(request: Request, { params }: Ctx) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const body = await readJson<{ segment_id?: unknown }>(request);
  if (!isUuid(id) || typeof body?.segment_id !== "string") return jsonErr("campaign id and segment_id required", 400);
  const { data, error } = await auth.sb.rpc("newsletter_segment_set", {
    p_campaign_id: id,
    p_segment_id: body.segment_id,
  });
  if (error) return fail(error);
  return jsonOk(data as object);
}
