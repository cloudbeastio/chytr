import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import {
  addContactsToCampaign,
  cleanIds,
  hasResendSegment,
  isUuid,
  SENDING_LIST_NOTE,
  summarizeResults,
  type MembersClient,
} from "@/lib/campaignMembersAdd";

/**
 * POST /cockpit/api/campaign-members — link an account (or contact) to a
 * campaign. Used by the account drawer "New campaign" flow after entity_create
 * so the new campaign shows up on the account's Campaigns related list.
 *
 * Body (single, unchanged): { campaign_id, account_id? | contact_id? }
 * Exactly one of account_id / contact_id required.
 *
 * Body (manual add of existing contacts, T#######):
 *   { campaign_id, contact_ids: string[], override_contact_ids?: string[] }
 * Each contact is inserted on its own; one refusal never stops the others.
 * Returns `results[]` (per contact: added | already_member |
 * blocked_relationship | blocked_newsletter_opt_out | sdr_rejected | error, with a stable `code` and a
 * plain `message`), `summary`, and `sending_list_note` when the campaign
 * feeds a Resend segment: the database queues new members for it (T#######).
 * Existing members are never updated, nothing is sent and this route makes no
 * Resend / Smartlead call. `override_contact_ids` must be a
 * subset of `contact_ids` — the UI sends only the names the operator
 * confirmed with "Add anyway".
 */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const body = await readJson<{
    campaign_id?: string;
    account_id?: string;
    contact_id?: string;
    contact_ids?: unknown;
    override_contact_ids?: unknown;
  }>(request);
  if (!body) return jsonErr("JSON body required", 400);

  if (body.contact_ids !== undefined) {
    return addMany(auth, body);
  }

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

type Auth = Extract<Awaited<ReturnType<typeof requireUser>>, { ok: true }>;

async function addMany(
  auth: Auth,
  body: { campaign_id?: string; contact_ids?: unknown; override_contact_ids?: unknown },
) {
  const campaignId = String(body.campaign_id || "").trim();
  if (!isUuid(campaignId)) return jsonErr("campaign_id required", 400);
  if (!Array.isArray(body.contact_ids)) {
    return jsonErr("contact_ids must be an array", 400);
  }
  const contactIds = cleanIds(body.contact_ids);
  if (contactIds.length === 0) return jsonErr("contact_ids required", 400);
  const wanted = new Set(contactIds);
  const overrideIds = cleanIds(body.override_contact_ids).filter((id) =>
    wanted.has(id),
  );

  // Read the campaign under RLS: confirms access and tells us whether it
  // feeds a Resend segment (sending-list note).
  const { data: campaign, error: cErr } = await auth.sb
    .from("campaigns")
    .select("id, name, status, metadata")
    .eq("id", campaignId)
    .maybeSingle();
  if (cErr) return jsonErr(cErr.message, 400);
  if (!campaign) return jsonErr("campaign not found", 404);

  const results = await addContactsToCampaign(
    auth.sb as unknown as MembersClient,
    campaignId,
    contactIds,
    {
      overrideIds,
      actor: { user_id: auth.user.id, email: auth.user.email ?? null },
    },
  );
  const summary = summarizeResults(results);
  const segment = hasResendSegment(
    campaign.metadata as Record<string, unknown> | null,
  );
  return jsonOk({
    ok: true,
    campaign: { id: campaign.id, name: campaign.name ?? null },
    results,
    summary,
    sending_list_note: segment && summary.added > 0 ? SENDING_LIST_NOTE : null,
  });
}
