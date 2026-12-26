import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

/**
 * POST /cockpit/api/campaign-members — link an account (or contact) to a
 * campaign. Used by the account drawer "New campaign" flow after entity_create
 * so the new campaign shows up on the account's Campaigns related list.
 *
 * Body: { campaign_id: string, account_id?: string, contact_id?: string }
 * Exactly one of account_id / contact_id required.
 */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const body = await readJson<{
    campaign_id?: string;
    account_id?: string;
    contact_id?: string;
  }>(request);
  if (!body) return jsonErr("JSON body required", 400);

  const campaignId = String(body.campaign_id || "").trim();
  const accountId = String(body.account_id || "").trim();
  const contactId = String(body.contact_id || "").trim();
  if (!campaignId) return jsonErr("campaign_id required", 400);
  if (Boolean(accountId) === Boolean(contactId)) {
    return jsonErr("provide exactly one of account_id or contact_id", 400);
  }

  const row: Record<string, unknown> = {
    campaign_id: campaignId,
    // DB CHECK: targeted|contacted|engaged|qualified|booked|converted|disqualified
    member_status: "targeted",
  };
  if (accountId) row.account_id = accountId;
  if (contactId) row.contact_id = contactId;

  const { data, error } = await auth.sb
    .from("campaign_members")
    .insert(row)
    .select("id,campaign_id,account_id,contact_id,member_status")
    .limit(1)
    .maybeSingle();
  if (error) {
    // Unique (campaign_id, account_id) — already a member is success for the
    // drawer "create + link" flow; don't fail the operator after create.
    if (error.code === "23505") {
      return jsonOk({ ok: true, linked: false, already_member: true });
    }
    return jsonErr(error.message, 400);
  }
  return jsonOk({ ok: true, linked: true, member: data });
}
