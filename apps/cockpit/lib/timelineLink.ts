/**
 * Timeline invite ↔ notes link (C3 human confirm).
 *
 * Fusion only joins on metadata.event_id (completeness redesign §3.1).
 * Extraction often skips that stamp → Gap + call-only twins. the operator clicks
 * a same-time/title candidate; we write event_id. Never auto-link.
 */
import type { FusedItem } from "@/lib/cbmainOps";

const PACIFIC_TZ = "America/Los_Angeles";
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TITLE_STOP = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "of",
  "to",
  "for",
  "with",
  "sync",
  "call",
  "meeting",
  "owner",
]);
const SELF_EMAILS = new Set([
  "owner@example.com",
  "user@example.com",
]);

export type TimelineLinkInput = {
  event_id?: string;
  meeting_activity_id?: string;
  replace?: boolean;
};

export type TimelineLinkOk = {
  ok: true;
  event_id: string;
  meeting_activity_id: string;
  replace: boolean;
};

export type TimelineLinkErr = { ok: false; error: string };

export type TimelineLinkCandidate = {
  kind: "meeting" | "gap";
  title: string;
  occurred_at: string | null;
  meeting_activity_id: string | null;
  event_id: string | null;
  score: number;
  reasons: string[];
};

export function pacificDayOf(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: PACIFIC_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

export function titleKey(title: string | null | undefined): string {
  return String(title || "")
    .split(":")[0]
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function titleTokens(title: string | null | undefined): Set<string> {
  return new Set(
    titleKey(title)
      .split(/\s+/)
      .filter((t) => t.length > 1 && !TITLE_STOP.has(t)),
  );
}

function attendeeEmails(item: FusedItem): Set<string> {
  const out = new Set<string>();
  for (const raw of item.lifecycle?.invite?.attendees || []) {
    const m = String(raw).match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
    if (!m) continue;
    const email = m[0].toLowerCase();
    if (SELF_EMAILS.has(email)) continue;
    out.add(email);
  }
  return out;
}

export function canOfferTimelineLink(item: FusedItem): boolean {
  if (item.fusion_status === "gap") return Boolean(item.gap_event_id);
  if (item.fusion_status === "call-only" || item.fusion_status === "held-stub") {
    return Boolean(item.meeting?.activity_id);
  }
  return false;
}

/**
 * Rank nearby unmatched twins. Same-day is enough to surface; title/time
 * /attendee overlap ranks. Different-day needs a strong title+time hit so
 * weekly recurrences don't cross-link.
 */
export function suggestTimelineLinks(
  source: FusedItem,
  peers: FusedItem[],
  max = 6,
): TimelineLinkCandidate[] {
  const wantMeetings = source.fusion_status === "gap";
  const wantGaps =
    source.fusion_status === "call-only" ||
    source.fusion_status === "held-stub";
  if (!wantMeetings && !wantGaps) return [];

  const srcDay = pacificDayOf(source.occurred_at);
  const srcTime = source.occurred_at ? Date.parse(source.occurred_at) : NaN;
  const srcKey = titleKey(source.title);
  const srcTokens = titleTokens(source.title);
  const srcEmails = attendeeEmails(source);
  const srcMeetingId = source.meeting?.activity_id
    ? String(source.meeting.activity_id)
    : null;
  const srcEventId = source.gap_event_id || null;

  const out: TimelineLinkCandidate[] = [];
  for (const row of peers) {
    if (wantMeetings) {
      if (
        row.fusion_status !== "call-only" &&
        row.fusion_status !== "held-stub"
      ) {
        continue;
      }
      if (!row.meeting?.activity_id) continue;
      if (srcMeetingId && String(row.meeting.activity_id) === srcMeetingId) {
        continue;
      }
    } else {
      if (row.fusion_status !== "gap" || !row.gap_event_id) continue;
      if (srcEventId && row.gap_event_id === srcEventId) continue;
    }

    const reasons: string[] = [];
    let score = 0;
    const rowTime = row.occurred_at ? Date.parse(row.occurred_at) : NaN;
    const rowDay = pacificDayOf(row.occurred_at);

    if (!Number.isNaN(srcTime) && !Number.isNaN(rowTime)) {
      const deltaMin = Math.abs(srcTime - rowTime) / 60_000;
      if (deltaMin === 0) {
        score += 100;
        reasons.push("same time");
      } else if (deltaMin <= 30) {
        score += 40;
        reasons.push("within 30m");
      } else if (deltaMin <= 120) {
        score += 15;
        reasons.push("within 2h");
      }
    }
    if (srcDay && rowDay && srcDay === rowDay) {
      score += 40;
      if (!reasons.includes("same time")) reasons.push("same day");
    }

    const rowKey = titleKey(row.title);
    if (
      srcKey &&
      rowKey &&
      (srcKey === rowKey || srcKey.includes(rowKey) || rowKey.includes(srcKey))
    ) {
      score += 50;
      reasons.push("title match");
    } else {
      const rowTokens = titleTokens(row.title);
      let overlap = 0;
      for (const t of srcTokens) if (rowTokens.has(t)) overlap += 1;
      if (overlap >= 2) {
        score += 25;
        reasons.push("title overlap");
      }
    }

    const rowEmails = attendeeEmails(row);
    if (srcEmails.size && rowEmails.size) {
      let shared = 0;
      for (const e of srcEmails) if (rowEmails.has(e)) shared += 1;
      if (shared > 0) {
        score += 20;
        reasons.push("shared attendees");
      }
    }

    if (score < 40) continue;
    if (srcDay && rowDay && srcDay !== rowDay && score < 90) continue;

    out.push({
      kind: wantMeetings ? "meeting" : "gap",
      title: row.title,
      occurred_at: row.occurred_at,
      meeting_activity_id: row.meeting?.activity_id
        ? String(row.meeting.activity_id)
        : null,
      event_id: row.gap_event_id || null,
      score,
      reasons,
    });
  }

  out.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
  return out.slice(0, max);
}

export function validateTimelineLinkInput(
  body: TimelineLinkInput | null | undefined,
): TimelineLinkOk | TimelineLinkErr {
  const eventId = String(body?.event_id || "").trim();
  const meetingId = String(body?.meeting_activity_id || "").trim();
  if (!eventId) return { ok: false, error: "event_id required" };
  if (eventId.length > 256) return { ok: false, error: "event_id too long" };
  if (!/^[A-Za-z0-9_.-]+$/.test(eventId)) {
    return { ok: false, error: "event_id has invalid characters" };
  }
  if (!UUID_RE.test(meetingId)) {
    return { ok: false, error: "meeting_activity_id must be a uuid" };
  }
  return {
    ok: true,
    event_id: eventId,
    meeting_activity_id: meetingId,
    replace: Boolean(body?.replace),
  };
}

export function alreadyLinkedConflict(
  existingEventId: string | null | undefined,
  nextEventId: string,
  replace: boolean,
): string | null {
  const cur = String(existingEventId || "").trim();
  if (!cur || cur === nextEventId) return null;
  if (replace) return null;
  return `meeting already linked to ${cur} — pass replace=true to overwrite`;
}

export function mergeMeetingEventId(
  metadata: Record<string, unknown> | null | undefined,
  eventId: string,
  audit: {
    linked_by: string;
    linked_at: string;
    calendar_activity_id?: string | null;
  },
): Record<string, unknown> {
  const next: Record<string, unknown> = {
    ...(metadata && typeof metadata === "object" ? metadata : {}),
    event_id: eventId,
    linked_from: "cockpit-timeline",
    linked_at: audit.linked_at,
    linked_by: audit.linked_by,
  };
  if (audit.calendar_activity_id) {
    next.linked_calendar_activity_id = audit.calendar_activity_id;
  }
  return next;
}
