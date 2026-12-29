/**
 * Search helpers for the manual "add to campaign" pickers (T#######).
 *
 * Both run DB-direct under the session JWT (RLS is the boundary), so they reach
 * rows beyond the 50-row `cockpit_data` cache — same contract as
 * `lib/mirrorListSearch.ts`.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { safeLike } from "./mirrorListSearch";
import { isPickableCampaign } from "./campaignMembersAdd";

export const PICKER_LIMIT = 25;

export type ContactCandidate = {
  id: string;
  full_name: string | null;
  email: string | null;
  title: string | null;
  account_id: string | null;
  account_name: string | null;
  relationship: string | null;
  /** Current status on THIS campaign, or null when not a member. */
  member_status: string | null;
};

type ContactRow = {
  id: string;
  full_name: string | null;
  email: string | null;
  title: string | null;
  account_id: string | null;
  relationship?: string | null;
  canonical_contact_id: string | null;
};

const CONTACT_COLS =
  "id, full_name, email, title, account_id, relationship, canonical_contact_id";

/**
 * Contacts matching `q` on name, email, slug OR company name. Canonical
 * (master) contacts only — merged duplicates never show as separate hits.
 */
export async function searchContactCandidates(
  sb: SupabaseClient,
  campaignId: string,
  q: string,
): Promise<ContactCandidate[]> {
  const safe = safeLike(q);
  const over = PICKER_LIMIT * 3;

  const [direct, companies] = await Promise.all([
    sb
      .from("contacts")
      .select(CONTACT_COLS)
      .or(`full_name.ilike.%${safe}%,email.ilike.%${safe}%,slug.ilike.%${safe}%`)
      .order("full_name")
      .limit(over),
    sb
      .from("accounts")
      .select("id, name")
      .or(`name.ilike.%${safe}%,domain.ilike.%${safe}%`)
      .limit(20),
  ]);
  if (direct.error) throw new Error(direct.error.message);

  const rows = new Map<string, ContactRow>();
  for (const r of (direct.data ?? []) as ContactRow[]) rows.set(String(r.id), r);

  const accountNames = new Map<string, string | null>();
  const companyIds = ((companies.data ?? []) as { id: string; name: string | null }[])
    .map((a) => {
      accountNames.set(String(a.id), a.name ?? null);
      return String(a.id);
    });
  if (companyIds.length > 0) {
    const byCompany = await sb
      .from("contacts")
      .select(CONTACT_COLS)
      .in("account_id", companyIds)
      .order("full_name")
      .limit(over);
    if (byCompany.error) throw new Error(byCompany.error.message);
    for (const r of (byCompany.data ?? []) as ContactRow[]) {
      if (!rows.has(String(r.id))) rows.set(String(r.id), r);
    }
  }

  const masters = [...rows.values()]
    .filter((r) => r.canonical_contact_id == null || r.canonical_contact_id === r.id)
    .sort((a, b) => (a.full_name || "").localeCompare(b.full_name || ""))
    .slice(0, PICKER_LIMIT);
  if (masters.length === 0) return [];

  const missingAccounts = [
    ...new Set(
      masters
        .map((r) => r.account_id)
        .filter((id): id is string => Boolean(id) && !accountNames.has(String(id))),
    ),
  ];
  const ids = masters.map((r) => String(r.id));
  const [accts, members] = await Promise.all([
    missingAccounts.length
      ? sb.from("accounts").select("id, name").in("id", missingAccounts)
      : Promise.resolve({ data: [], error: null }),
    sb
      .from("campaign_members")
      .select("contact_id, member_status")
      .eq("campaign_id", campaignId)
      .in("contact_id", ids),
  ]);
  for (const a of (accts.data ?? []) as { id: string; name: string | null }[]) {
    accountNames.set(String(a.id), a.name ?? null);
  }
  const memberStatus = new Map<string, string>();
  for (const m of (members.data ?? []) as {
    contact_id: string | null;
    member_status: string | null;
  }[]) {
    if (m.contact_id) memberStatus.set(String(m.contact_id), m.member_status || "member");
  }

  return masters.map((r) => ({
    id: String(r.id),
    full_name: r.full_name ?? null,
    email: r.email ?? null,
    title: r.title ?? null,
    account_id: r.account_id ?? null,
    account_name: r.account_id ? accountNames.get(String(r.account_id)) ?? null : null,
    relationship: r.relationship ?? null,
    member_status: memberStatus.get(String(r.id)) ?? null,
  }));
}

export type CampaignOption = {
  id: string;
  name: string | null;
  status: string | null;
  /** Current status of THIS contact on the campaign, or null. */
  member_status: string | null;
  /** Campaign feeds a Resend newsletter segment. */
  newsletter: boolean;
};

/**
 * Campaigns for the contact-side picker. Archived and completed campaigns are
 * hidden. Empty `q` returns the most recently updated pickable campaigns.
 */
export async function searchCampaignOptions(
  sb: SupabaseClient,
  contactId: string,
  q: string,
): Promise<CampaignOption[]> {
  let query = sb
    .from("campaigns")
    .select("id, name, status, metadata, updated_at")
    .not("status", "in", "(archived,completed)");
  if (q) {
    const safe = safeLike(q);
    query = query.or(`name.ilike.%${safe}%,slug.ilike.%${safe}%`).order("name");
  } else {
    query = query.order("updated_at", { ascending: false });
  }
  const { data, error } = await query.limit(PICKER_LIMIT);
  if (error) throw new Error(error.message);
  const rows = ((data ?? []) as {
    id: string;
    name: string | null;
    status: string | null;
    metadata: Record<string, unknown> | null;
  }[]).filter(isPickableCampaign);
  if (rows.length === 0) return [];

  const { data: mem } = await sb
    .from("campaign_members")
    .select("campaign_id, member_status")
    .eq("contact_id", contactId)
    .in(
      "campaign_id",
      rows.map((r) => String(r.id)),
    );
  const status = new Map<string, string>();
  for (const m of (mem ?? []) as { campaign_id: string; member_status: string | null }[]) {
    status.set(String(m.campaign_id), m.member_status || "member");
  }
  return rows.map((r) => {
    const resend = r.metadata?.resend as Record<string, unknown> | undefined;
    return {
      id: String(r.id),
      name: r.name ?? null,
      status: r.status ?? null,
      member_status: status.get(String(r.id)) ?? null,
      newsletter:
        typeof resend?.segment_id === "string" && resend.segment_id.trim() !== "",
    };
  });
}
