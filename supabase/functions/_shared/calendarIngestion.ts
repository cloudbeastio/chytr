import { type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  exchangeGoogleAccessFromRefresh,
  findOrCreateCorporateAccount,
  findOrCreatePersonalAccount,
  upgradeEmailAsName,
} from "./gmailIngestion.ts";
import { isFreeEmailDomain } from "./domainUtils.ts";
import { checkEntityNameMatch, writeMergeProposal } from "./entityResolutionHelper.ts";
import { calendarAttendeeRole, calendarAttendeesPayload } from "./calendarAttendees.ts";
import { CALENDAR_BASE } from "./googleApi.ts";
import { getIntegrationSecret } from "./integrationSecret.ts";

const EXCHANGE_TIMEOUT_MS = 25_000;

export type IngestionCalendarJob = {
  v?: number;
  ingestion_source: string;
  user_id: string;
  connection_id: string;
  account_email?: string | null;
  surface: string;
  job_type: string;
  resource_id: string; // Google Calendar event ID
};

type CalAttendee = {
  email?: string;
  displayName?: string;
  self?: boolean;
  responseStatus?: string;
  organizer?: boolean;
};

type CalDateTime = { dateTime?: string; date?: string };

type CalEvent = {
  id?: string;
  summary?: string;
  description?: string;
  status?: string;
  htmlLink?: string;
  start?: CalDateTime;
  end?: CalDateTime;
  attendees?: CalAttendee[];
  organizer?: { email?: string; displayName?: string; self?: boolean };
  location?: string;
  hangoutLink?: string;
  created?: string;
  updated?: string;
};

function parseEventDate(dt: CalDateTime | undefined): string {
  if (!dt) return new Date().toISOString();
  const raw = dt.dateTime ?? dt.date;
  if (!raw) return new Date().toISOString();
  const p = Date.parse(raw);
  return Number.isNaN(p) ? new Date().toISOString() : new Date(p).toISOString();
}

function buildContent(event: CalEvent): string {
  const parts: string[] = [];
  if (event.description) parts.push(event.description.trim());
  const where = event.location?.trim() || event.hangoutLink?.trim() || "";
  if (where) parts.push(`Location: ${where}`);
  const attendees = (event.attendees ?? [])
    .filter((a) => a.email)
    .map((a) => `${a.displayName ?? a.email} <${a.email}>${a.organizer ? " [organizer]" : ""}`)
    .join(", ");
  if (attendees) parts.push(`Attendees: ${attendees}`);
  const start = event.start?.dateTime ?? event.start?.date ?? "";
  const end = event.end?.dateTime ?? event.end?.date ?? "";
  if (start) parts.push(`Start: ${start}`);
  if (end) parts.push(`End: ${end}`);
  return parts.join("\n\n").slice(0, 50_000);
}

/**
 * Sets the status of an event that is already saved to cancelled. Does nothing for an event nobody saved (T#######).
 * Installs only: the status cancels the brief, and on our own database a brief moves on to the next meeting
 * instead ((internal agent config), "Roll-forward lifecycle").
 */
export async function markEventCancelled(sb: SupabaseClient, eventId: string): Promise<void> {
  const { data: managed, error: me } = await sb.rpc("_background_jobs_managed");
  if (me) throw me;
  if (managed !== true) return;
  const { data, error } = await sb
    .from("activities")
    .select("id, raw_payload")
    .eq("source", "google_calendar")
    .eq("source_id", eventId)
    .maybeSingle();
  if (error) throw error;
  const row = data as { id: string; raw_payload: Record<string, unknown> | null } | null;
  if (!row || row.raw_payload?.status === "cancelled") return;
  const { error: ue } = await sb
    .from("activities")
    .update({ raw_payload: { ...(row.raw_payload ?? {}), status: "cancelled" } } as never)
    .eq("id", row.id);
  if (ue) throw ue;
}

export async function processCalendarIngestionJob(
  sb: SupabaseClient,
  job: IngestionCalendarJob,
): Promise<void> {
  const { data: rtoken, error: re } = await sb.rpc("integration_get_google_refresh", {
    p_connection_id: job.connection_id,
  });
  if (re) throw re;
  if (typeof rtoken !== "string" || rtoken.length === 0) {
    throw new Error("connection_revoked_or_no_refresh");
  }

  const clientId = ((await getIntegrationSecret(sb, "google", "client_id")) ?? "").trim();
  const clientSecret = ((await getIntegrationSecret(sb, "google", "client_secret")) ?? "").trim();
  if (!clientId || !clientSecret) throw new Error("missing_google_oauth");

  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), EXCHANGE_TIMEOUT_MS);
  let access: string;
  try {
    access = await exchangeGoogleAccessFromRefresh(rtoken, clientId, clientSecret, ac.signal);
  } finally {
    clearTimeout(t);
  }

  const ac2 = new AbortController();
  const t2 = setTimeout(() => ac2.abort(), EXCHANGE_TIMEOUT_MS);
  let event: CalEvent;
  try {
    const url = `${CALENDAR_BASE}/events/${encodeURIComponent(job.resource_id)}`;
    const r = await fetch(url, {
      headers: { Authorization: `Bearer ${access}` },
      signal: ac2.signal,
    });
    if (!r.ok) {
      const txt = await r.text();
      // 404 = event deleted
      if (r.status === 404) {
        await markEventCancelled(sb, job.resource_id);
        return;
      }
      throw new Error(`calendar_event_fetch ${r.status}: ${txt.slice(0, 300)}`);
    }
    event = (await r.json()) as CalEvent;
  } finally {
    clearTimeout(t2);
  }

  // A cancelled event is not saved. On an install, one that was saved before has to know: its brief and its task depend on it.
  if (event.status === "cancelled") {
    await markEventCancelled(sb, job.resource_id);
    return;
  }

  const { data: prof, error: pe } = await sb
    .from("user_profiles")
    .select("team_id")
    .eq("user_id", job.user_id)
    .maybeSingle();
  if (pe) throw pe;
  const teamId = (prof as { team_id?: string } | null)?.team_id ?? null;
  const me = (job.account_email ?? "").toLowerCase().trim();

  const actRow = {
    type: "calendar_event",
    source: "google_calendar",
    source_id: job.resource_id,
    occurred_at: parseEventDate(event.start),
    summary: (event.summary ?? "Untitled event").slice(0, 2000),
    content: buildContent(event) || null,
    raw_payload: {
      event_id: event.id,
      html_link: event.htmlLink,
      status: event.status,
      start: event.start,
      end: event.end,
      location: event.location || null,
      hangoutLink: event.hangoutLink || null,
      organizer: event.organizer,
      attendee_count: (event.attendees ?? []).length,
      attendees: calendarAttendeesPayload(event.attendees),
    },
    owner_user_id: job.user_id,
    team_id: teamId,
  };

  const { data: existing, error: ge } = await sb
    .from("activities")
    .select("id")
    .eq("source", "google_calendar")
    .eq("source_id", job.resource_id)
    .maybeSingle();
  if (ge) throw ge;

  let actId: string;
  if (existing?.id) {
    const { data: u, error: ue } = await sb
      .from("activities")
      .update(actRow)
      .eq("id", (existing as { id: string }).id)
      .select("id")
      .single();
    if (ue) throw ue;
    actId = (u as { id: string }).id;
  } else {
    const { data: ins, error: ie } = await sb
      .from("activities")
      .insert(actRow)
      .select("id")
      .single();
    if (ie) throw ie;
    actId = (ins as { id: string }).id;
  }

  // Map attendees → contacts + accounts + bridges
  const attendees = (event.attendees ?? []).filter((a) => a.email && a.email !== me);
  // Also include organizer if different from attendees list
  if (event.organizer?.email && event.organizer.email !== me) {
    const already = attendees.find((a) => a.email === event.organizer!.email);
    if (!already) {
      attendees.push({ email: event.organizer.email, displayName: event.organizer.displayName });
    }
  }

  for (const att of attendees) {
    const email = att.email!.toLowerCase();
    const domain = email.split("@")[1] ?? "";
    const isFree = isFreeEmailDomain(domain);
    let accountId: string | null = null;

    if (domain && !isFree) {
      accountId = await findOrCreateCorporateAccount(sb, job.user_id, teamId, domain);
    } else {
      accountId = await findOrCreatePersonalAccount(sb, job.user_id, teamId);
    }

    const { data: cRow, error: cce } = await sb
      .from("contacts")
      .select("id")
      .ilike("email", email)
      .eq("owner_user_id", job.user_id)
      .limit(1)
      .maybeSingle();
    if (cce) throw cce;

    let cId: string;
    if (cRow?.id) {
      cId = (cRow as { id: string }).id;
      if (att.displayName) {
        await upgradeEmailAsName(sb, cId, att.displayName);
      }
    } else {
      const displayName = att.displayName ?? email.split("@")[0];
      const { data: cIns, error: cie } = await sb
        .from("contacts")
        .insert({
          email,
          full_name: displayName,
          account_id: accountId,
          owner_user_id: job.user_id,
          team_id: teamId,
        } as never)
        .select("id")
        .single();
      if (cie) throw cie;
      cId = (cIns as { id: string }).id;

      // Check for fuzzy entity name match → write merge_proposal for human review
      if (displayName && !displayName.includes("@")) {
        const candidate = await checkEntityNameMatch(sb, displayName, job.user_id, cId);
        if (candidate) {
          await writeMergeProposal(sb, {
            newContactId: cId,
            newContactEmail: email,
            newContactName: displayName,
            candidateEntityId: candidate.id,
            candidateCanonicalName: candidate.canonical_name,
            similarity: candidate.similarity,
            ownerUserId: job.user_id,
          });
        }
      }
    }

    const { error: be } = await sb
      .from("email_contact_bridges")
      .upsert(
        { email_activity_id: actId, contact_id: cId, owner_user_id: job.user_id, team_id: teamId } as never,
        { onConflict: "email_activity_id,contact_id" },
      );
    if (be) throw be;

    const orgEmail = (event.organizer?.email ?? "").toLowerCase();
    const { error: le } = await sb.from("activity_contact_links").upsert(
      {
        activity_id: actId,
        contact_id: cId,
        owner_user_id: job.user_id,
        team_id: teamId,
        confidence: 1,
        link_source: "rule:calendar_ingest",
        role: calendarAttendeeRole(email, att.organizer, orgEmail),
      } as never,
      { onConflict: "activity_id,contact_id" },
    );
    if (le) throw le;
  }
  try {
    const { runIngestionOrchestrator } = await import("./ingestionOrchestrator.ts");
    await runIngestionOrchestrator(sb, actId);
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    console.error(JSON.stringify({ evt: "orchestrator_calendar_fail", activity_id: actId, error: m }));
  }

  try {
    const { syncSdrBookingFromCalendarActivity } = await import("./sdrCampaignMemberStatus.ts");
    const sync = await syncSdrBookingFromCalendarActivity(sb, {
      activityId: actId,
      ownerUserId: job.user_id,
      calendarEventId: job.resource_id,
      rawPayload: actRow.raw_payload as Record<string, unknown>,
      occurredAtIso: actRow.occurred_at,
    });
    if (sync.booked > 0 || sync.qualification_cards > 0) {
      console.log(
        JSON.stringify({
          evt: "sdr_campaign_member_booking_sync",
          activity_id: actId,
          booked: sync.booked,
          qualification_cards: sync.qualification_cards,
        }),
      );
    }
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    console.error(JSON.stringify({ evt: "sdr_campaign_member_booking_sync_fail", activity_id: actId, error: m }));
  }
}
