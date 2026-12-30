/**
 * The readiness gate — the ONE load-bearing, correctness-critical predicate of
 * the DB-SoT meeting lane (design §1). Isolated here, dependency-free (no
 * npm:/Deno imports), so it is unit-tested directly under `node --test` (the
 * started-vs-finished adversarial case) with zero network/runtime.
 *
 * the operator (2026-07-29): Notion creates the meeting page at meeting START (empty
 * live-notes shell); the AI Notetaker writes the Summary at meeting END. So a
 * page existing is NOT proof it is ready. Ready iff:
 *   Summary non-empty (Notetaker's end-of-meeting signal, verified 2026-07-29)
 *   AND the page has been stable for >= settleMinutes (half-write guard).
 */

import { plainText, type NotionPage, type NotionProp } from "./notionApi.ts";

// Notion "Meeting Notes" DATABASE id (from the DB URL, the operator 2026-07-29) — the id
// REST /databases/{id}/query wants. NOTE this differs from the data-source /
// collection id (00000000-0000-4000-a000-c558dbf0222c) the Notion MCP uses.
// Used only when nothing is saved under Integrations (notion.meetings_database), the
// NOTION_MEETING_NOTES_DB_ID secret is unset and the request names no db_id. A self-hosted
// install ships with no default (scripts/oss/manifest.json) and has to choose one.
// The DB must also be shared with the the private repo REST integration.
export const MEETING_NOTES_DB_ID_DEFAULT = "";

// The property the AI Notetaker populates at meeting END (verified 2026-07-29:
// present on un-enriched rows, absent mid-call). This is the readiness signal.
export const SUMMARY_PROP = "Summary";
export const DATE_PROP = "Date";
export const TITLE_PROP = "Meeting name";
export const EVENT_ID_PROPS = ["Event ID", "event_id"] as const;
export const CALENDAR_MATCH_PROP = "Calendar Match";

export type ReadinessReason =
  | "ready"
  | "no_summary" // started-but-empty shell — the case the gate must NEVER ingest
  | "settling" // summary present but page edited too recently (half-write guard)
  | "no_last_edited"; // defensive: page carried no last_edited_time

export type MeetingCandidate = {
  notionPageId: string;
  title: string | null;
  summary: string;
  summaryLen: number;
  occurredAt: string | null;
  eventId: string | null;
  lastEditedTime: string | null;
  createdTime: string | null; // T#######: page created_time — age anchor when Date is empty
  ready: boolean;
  reason: ReadinessReason;
};

/** Notion Event ID / Calendar Match — often empty; SQL stamp is the backstop. */
export function notionEventId(props: Record<string, NotionProp>): string | null {
  for (const name of EVENT_ID_PROPS) {
    const raw = (plainText(props[name]) ?? "").trim();
    if (raw) return raw.slice(0, 256);
  }
  const match = (plainText(props[CALENDAR_MATCH_PROP]) ?? "").trim();
  return match ? match.slice(0, 256) : null;
}

/**
 * Pure. A started-but-empty page → reason "no_summary", ready=false (never
 * ingest). A transcript-ready, stable page → reason "ready", ready=true. A
 * summary-present page still inside the settle window → "settling" (ingest on a
 * later pass once stable). Everything is injected (nowMs) so it is fully tested.
 */
export function classifyMeetingReadiness(
  page: NotionPage,
  nowMs: number,
  settleMinutes: number,
  minSummaryChars: number,
): MeetingCandidate {
  const props: Record<string, NotionProp> = page.properties ?? {};
  const summary = (plainText(props[SUMMARY_PROP]) ?? "").trim();
  const summaryLen = summary.length;
  // Every Notion database has exactly one title column, whatever it is called.
  const titleValue = props[TITLE_PROP] ?? Object.values(props).find((x) => x?.type === "title");
  const title = (plainText(titleValue) ?? "").trim() || null;

  // Date property may be absent on un-enriched rows; the per-note agent recovers
  // the real start via calendar match. This is only a placeholder occurred_at.
  let occurredAt: string | null = null;
  const dp = props[DATE_PROP] as { type?: string; date?: { start?: string } } | undefined;
  if (dp?.type === "date" && dp.date?.start) occurredAt = dp.date.start;

  const lastEditedTime = page.last_edited_time ?? null;

  let reason: ReadinessReason;
  if (summaryLen < minSummaryChars) {
    reason = "no_summary";
  } else if (!lastEditedTime) {
    reason = "no_last_edited";
  } else {
    const editedMs = Date.parse(lastEditedTime);
    const ageMin = Number.isFinite(editedMs) ? (nowMs - editedMs) / 60000 : Infinity;
    reason = ageMin >= settleMinutes ? "ready" : "settling";
  }

  return {
    notionPageId: page.id,
    title,
    summary,
    summaryLen,
    occurredAt,
    eventId: notionEventId(props),
    lastEditedTime,
    createdTime: page.created_time ?? null,
    ready: reason === "ready",
    reason,
  };
}
