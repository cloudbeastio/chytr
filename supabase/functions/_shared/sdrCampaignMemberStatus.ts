import { type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  CAMPAIGN_MEMBER_STATUSES,
  replyTextLooksLikeMeetingBooked,
} from "./sdrMemberBookingSignals.mjs";

export { CAMPAIGN_MEMBER_STATUSES, replyTextLooksLikeMeetingBooked };

export type CampaignMemberStatus = (typeof CAMPAIGN_MEMBER_STATUSES)[number];

const STATUSES_CAN_BOOK: ReadonlySet<string> = new Set([
  "targeted",
  "contacted",
  "engaged",
  "qualified",
  "converted",
]);

type RpcUpdateResult = {
  applied?: boolean;
  id?: string;
  member_status?: string;
  previous_member_status?: string;
};

async function rpcCampaignMemberUpdate(
  sb: SupabaseClient,
  args: {
    memberId: string;
    memberStatus?: string;
    metadataSdr?: Record<string, unknown>;
    actor: string;
    src: string;
  },
): Promise<RpcUpdateResult | null> {
  const { data, error } = await sb.rpc("campaign_member_update", {
    p_member_id: args.memberId,
    p_member_status: args.memberStatus ?? null,
    p_metadata_sdr: args.metadataSdr ?? null,
    p_actor: args.actor,
    p_src: args.src,
  });
  if (error) throw error;
  return (data ?? null) as RpcUpdateResult | null;
}

async function loadSdrCampaignMembersForContact(
  sb: SupabaseClient,
  contactId: string,
  ownerUserId: string,
): Promise<
  {
    id: string;
    member_status: string;
    campaign_id: string;
    campaign_slug: string | null;
    campaign_name: string | null;
  }[]
> {
  const { data, error } = await sb
    .from("campaign_members")
    .select(
      "id, member_status, campaign_id, campaigns!inner(id, slug, name, status, metadata, owner_user_id)",
    )
    .eq("contact_id", contactId)
    .eq("campaigns.owner_user_id", ownerUserId)
    .eq("campaigns.status", "active");
  if (error) throw error;
  const rows = (data ?? []) as Record<string, unknown>[];
  const out: {
    id: string;
    member_status: string;
    campaign_id: string;
    campaign_slug: string | null;
    campaign_name: string | null;
  }[] = [];
  for (const row of rows) {
    const camp = row.campaigns as Record<string, unknown> | undefined;
    const meta = camp?.metadata as Record<string, unknown> | undefined;
    if (!meta || meta.sdr == null) continue;
    out.push({
      id: String(row.id),
      member_status: String(row.member_status ?? "targeted"),
      campaign_id: String(row.campaign_id),
      campaign_slug: camp?.slug != null ? String(camp.slug) : null,
      campaign_name: camp?.name != null ? String(camp.name) : null,
    });
  }
  return out;
}

export async function markCampaignMemberBooked(
  sb: SupabaseClient,
  args: {
    memberId: string;
    ownerUserId: string;
    actor: string;
    src: "calendar" | "gmail_reply" | "agent";
    calendarEventId?: string | null;
    activityId?: string | null;
    gmailThreadId?: string | null;
    evidenceSnippet?: string | null;
  },
): Promise<{ updated: boolean; result?: RpcUpdateResult | null; reason?: string }> {
  const { data: row, error } = await sb
    .from("campaign_members")
    .select("id, member_status, owner_user_id")
    .eq("id", args.memberId)
    .maybeSingle();
  if (error) throw error;
  if (!row?.id) return { updated: false, reason: "member_not_found" };
  if (String((row as { owner_user_id?: string }).owner_user_id) !== args.ownerUserId) {
    return { updated: false, reason: "owner_mismatch" };
  }
  const status = String((row as { member_status?: string }).member_status ?? "");
  if (status === "booked" || status === "qualified") {
    return { updated: false, reason: "already_booked_or_qualified" };
  }
  if (status === "disqualified") return { updated: false, reason: "disqualified" };
  if (!STATUSES_CAN_BOOK.has(status)) {
    return { updated: false, reason: `status_not_bookable:${status}` };
  }

  const metadata_sdr: Record<string, unknown> = {
    meeting_booked_at: new Date().toISOString(),
    booking_source: args.src,
  };
  if (args.calendarEventId) metadata_sdr.calendar_event_id = args.calendarEventId;
  if (args.activityId) metadata_sdr.booking_activity_id = args.activityId;
  if (args.gmailThreadId) metadata_sdr.gmail_thread_id = args.gmailThreadId;
  if (args.evidenceSnippet) {
    metadata_sdr.booking_evidence = String(args.evidenceSnippet).slice(0, 500);
  }

  const result = await rpcCampaignMemberUpdate(sb, {
    memberId: args.memberId,
    memberStatus: "booked",
    metadataSdr: metadata_sdr,
    actor: args.actor,
    src: args.src,
  });
  return { updated: true, result };
}

export async function markBookedForContactOnSdrCampaigns(
  sb: SupabaseClient,
  args: {
    contactId: string;
    ownerUserId: string;
    actor: string;
    src: "calendar" | "gmail_reply" | "agent";
    calendarEventId?: string | null;
    activityId?: string | null;
    gmailThreadId?: string | null;
    evidenceSnippet?: string | null;
  },
): Promise<{ members_updated: number; member_ids: string[] }> {
  const members = await loadSdrCampaignMembersForContact(sb, args.contactId, args.ownerUserId);
  const member_ids: string[] = [];
  for (const m of members) {
    const r = await markCampaignMemberBooked(sb, {
      memberId: m.id,
      ownerUserId: args.ownerUserId,
      actor: args.actor,
      src: args.src,
      calendarEventId: args.calendarEventId,
      activityId: args.activityId,
      gmailThreadId: args.gmailThreadId,
      evidenceSnippet: args.evidenceSnippet,
    });
    if (r.updated) member_ids.push(m.id);
  }
  return { members_updated: member_ids.length, member_ids };
}

function parseEventEndMs(raw: unknown): number | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as { dateTime?: string; date?: string };
  const s = o.dateTime ?? o.date;
  if (!s) return null;
  const p = Date.parse(s);
  return Number.isNaN(p) ? null : p;
}

export async function syncSdrBookingFromCalendarActivity(
  sb: SupabaseClient,
  args: {
    activityId: string;
    ownerUserId: string;
    calendarEventId: string;
    rawPayload: Record<string, unknown>;
    occurredAtIso: string;
  },
): Promise<{ booked: number; qualification_cards: number }> {
  const endMs = parseEventEndMs(args.rawPayload.end) ??
    Date.parse(args.occurredAtIso);
  const now = Date.now();
  const isPast = endMs != null && endMs < now;

  const { data: links, error: le } = await sb
    .from("activity_contact_links")
    .select("contact_id")
    .eq("activity_id", args.activityId);
  if (le) throw le;

  let booked = 0;
  let qualification_cards = 0;
  const contactIds = [
    ...new Set(
      ((links ?? []) as { contact_id?: string }[])
        .map((l) => l.contact_id)
        .filter((id): id is string => typeof id === "string" && id.length > 0),
    ),
  ];

  for (const contactId of contactIds) {
    if (!isPast) {
      const r = await markBookedForContactOnSdrCampaigns(sb, {
        contactId,
        ownerUserId: args.ownerUserId,
        actor: "calendar-ingest",
        src: "calendar",
        calendarEventId: args.calendarEventId,
        activityId: args.activityId,
      });
      booked += r.members_updated;
    } else {
      const members = await loadSdrCampaignMembersForContact(sb, contactId, args.ownerUserId);
      for (const m of members) {
        if (m.member_status !== "booked") continue;
        const created = await proposeCampaignMemberQualification(sb, {
          memberId: m.id,
          ownerUserId: args.ownerUserId,
          activityId: args.activityId,
          campaignSlug: m.campaign_slug,
          campaignName: m.campaign_name,
        });
        if (created) qualification_cards++;
      }
    }
  }

  return { booked, qualification_cards };
}

export async function tryMarkBookedFromGmailReplyActivity(
  sb: SupabaseClient,
  args: {
    activityId: string;
    ownerUserId: string;
    activityType: string;
    content: string | null;
    rawPayload: Record<string, unknown> | null;
  },
): Promise<{ members_updated: number }> {
  if (args.activityType !== "gmail_thread") return { members_updated: 0 };
  const body = [args.content ?? "", JSON.stringify(args.rawPayload ?? {})].join("\n");
  if (!replyTextLooksLikeMeetingBooked(body)) return { members_updated: 0 };

  const contactIds = new Set<string>();
  const { data: emailLinks, error: ele } = await sb
    .from("email_contact_bridges")
    .select("contact_id")
    .eq("email_activity_id", args.activityId);
  if (ele) throw ele;
  for (const row of emailLinks ?? []) {
    const id = (row as { contact_id?: string }).contact_id;
    if (id) contactIds.add(id);
  }
  const { data: actLinks, error: ale } = await sb
    .from("activity_contact_links")
    .select("contact_id")
    .eq("activity_id", args.activityId);
  if (ale) throw ale;
  for (const row of actLinks ?? []) {
    const id = (row as { contact_id?: string }).contact_id;
    if (id) contactIds.add(id);
  }

  const threadId =
    typeof args.rawPayload?.thread_id === "string"
      ? args.rawPayload.thread_id
      : typeof args.rawPayload?.threadId === "string"
        ? args.rawPayload.threadId
        : null;

  let members_updated = 0;
  for (const contactId of contactIds) {
    const r = await markBookedForContactOnSdrCampaigns(sb, {
      contactId,
      ownerUserId: args.ownerUserId,
      actor: "gmail-ingest",
      src: "gmail_reply",
      activityId: args.activityId,
      gmailThreadId: threadId,
      evidenceSnippet: (args.content ?? "").slice(0, 500),
    });
    members_updated += r.members_updated;
  }
  return { members_updated };
}

export async function proposeCampaignMemberQualification(
  sb: SupabaseClient,
  args: {
    memberId: string;
    ownerUserId: string;
    activityId?: string | null;
    campaignSlug?: string | null;
    campaignName?: string | null;
  },
): Promise<boolean> {
  const { data: member, error: me } = await sb
    .from("campaign_members")
    .select("id, member_status, contact_id, account_id, campaign_id")
    .eq("id", args.memberId)
    .maybeSingle();
  if (me) throw me;
  if (!member?.id) return false;
  if (String((member as { member_status?: string }).member_status) !== "booked") {
    return false;
  }

  const dupQ = sb
    .from("approvals")
    .select("id")
    .eq("item_type", "sdr_meeting_qualify")
    .eq("item_id", args.memberId)
    .eq("status", "pending")
    .limit(1);
  const { data: dup, error: de } = await dupQ.maybeSingle();
  if (de) throw de;
  if (dup?.id) return false;

  const label = args.campaignName ?? args.campaignSlug ?? "SDR campaign";
  const title = `Qualify SDR meeting (${label})`.slice(0, 500);
  const summary =
    "Sales Director: confirm this booked meeting passed the qualification bar. Approve → member_status qualified. Reject → stays booked.".slice(
      0,
      2000,
    );

  const on_approve = {
    kind: "campaign_member_status",
    member_id: args.memberId,
    member_status: "qualified",
    metadata_sdr: {
      qualification_requested_at: new Date().toISOString(),
      meeting_activity_id: args.activityId ?? null,
    },
    actor: "sales-director",
    src: "approval",
  };

  const { error: ie } = await sb.from("approvals").insert({
    item_type: "sdr_meeting_qualify",
    item_id: args.memberId,
    item_snapshot: {
      member_id: args.memberId,
      contact_id: (member as { contact_id?: string }).contact_id ?? null,
      account_id: (member as { account_id?: string }).account_id ?? null,
      campaign_id: (member as { campaign_id?: string }).campaign_id,
      current_member_status: "booked",
      proposed_member_status: "qualified",
    },
    requested_by: "sdr-booking-sync",
    assigned_to: "human",
    status: "pending",
    owner_user_id: args.ownerUserId,
    title,
    summary,
    on_approve,
    source_activity_id: args.activityId ?? null,
    activity_id: args.activityId ?? null,
  } as never);
  if (ie) {
    if (ie.code === "23505") return false;
    throw ie;
  }
  return true;
}
