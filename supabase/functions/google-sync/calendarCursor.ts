/**
 * Google Calendar poll cursor for google-sync (T#######). Pure: no Deno, no network.
 *
 * Three rules the old inline code broke:
 *   - a dead sync token (410) is dropped. It used to be saved again, so the calendar never recovered;
 *   - page 2 and later of an incremental window keep the sync token the window started with;
 *   - an incremental window asks for single events, like the first one. Without it a changed recurring
 *     meeting comes back as its series, not its occurrences.
 */

export type CalSyncCursor = {
  last_poll_at?: string;
  last_full_sync_at?: string;
  next_page_token?: string;
  page_sync_token?: string;
  window_started_at?: string;
  sync_token?: string;
  horizon?: string;
  enqueued?: number;
  last_error?: string;
  last_error_at?: string;
  last_error_code?: string;
};

/** How one run's page loop ended. */
export type CalLoopOutcome =
 | { kind: "complete"; enqueued: number; syncToken: string | undefined }
 | { kind: "budget"; enqueued: number; pageToken: string | undefined }
 | { kind: "expired"; enqueued: number }
 | { kind: "error"; enqueued: number; pageToken: string | undefined; error: string; code: string };
/** The first import starts this many days back. */
export const CAL_FIRST_IMPORT_DAYS = 30;
/** Events further ahead than this are left out until they come closer (see horizonStep). */
export const CAL_AHEAD_DAYS = 365;
const DAY_MS = 86_400_000;

export function calendarListParams(cursor: CalSyncCursor, runStartedAt: string, pageToken?: string): Record<string, string> {
  const params: Record<string, string> = { maxResults: "250", singleEvents: "true" };
  const incrementalToken = cursor.next_page_token ? cursor.page_sync_token : cursor.sync_token;
  if (incrementalToken) {
    params.syncToken = incrementalToken;
  } else {
    const windowStart = cursor.next_page_token && cursor.window_started_at ? cursor.window_started_at : runStartedAt;
    params.orderBy = "updated";
    params.timeMin = new Date(new Date(windowStart).getTime() - CAL_FIRST_IMPORT_DAYS * DAY_MS).toISOString();
  }
  if (pageToken) {
    params.pageToken = pageToken;
  }
  return params;
}

export function wantEvent(ev: { status?: string; start?: { dateTime?: string; date?: string } }, aheadUntil: string): boolean {
  if (ev.status === "cancelled") return true;
  if (!ev.start) return true;
  const raw = ev.start.dateTime ?? ev.start.date;
  if (!raw) return true;
  const startMs = new Date(raw).getTime();
  if (Number.isNaN(startMs)) return true;
  return startMs <= new Date(aheadUntil).getTime();
}

export function nextCalendarCursor(prev: CalSyncCursor, outcome: CalLoopOutcome, runStartedAt: string, now: string): CalSyncCursor {
  const windowStart = prev.next_page_token && prev.window_started_at ? prev.window_started_at : runStartedAt;
  const base: CalSyncCursor = { last_poll_at: now, enqueued: outcome.enqueued };
  if (prev.horizon !== undefined) base.horizon = prev.horizon;

  switch (outcome.kind) {
    case "complete": {
      const out: CalSyncCursor = { ...base, last_full_sync_at: windowStart };
      const st = outcome.syncToken ?? prev.sync_token;
      if (st !== undefined) out.sync_token = st;
      return out;
    }
    case "expired": {
      const out: CalSyncCursor = { ...base };
      if (prev.last_full_sync_at !== undefined) out.last_full_sync_at = prev.last_full_sync_at;
      return out;
    }
    case "budget": {
      const incrementalToken = prev.next_page_token ? prev.page_sync_token : prev.sync_token;
      const out: CalSyncCursor = { ...base, window_started_at: windowStart };
      if (prev.last_full_sync_at !== undefined) out.last_full_sync_at = prev.last_full_sync_at;
      if (prev.sync_token !== undefined) out.sync_token = prev.sync_token;
      if (outcome.pageToken !== undefined) out.next_page_token = outcome.pageToken;
      if (incrementalToken !== undefined) out.page_sync_token = incrementalToken;
      return out;
    }
    case "error": {
      const incrementalToken = prev.next_page_token ? prev.page_sync_token : prev.sync_token;
      const dropPage = outcome.pageToken !== undefined && outcome.pageToken === prev.next_page_token;
      const out: CalSyncCursor = {
        ...base,
        last_error: outcome.error.slice(0, 300),
        last_error_at: now,
        last_error_code: outcome.code,
      };
      if (prev.last_full_sync_at !== undefined) out.last_full_sync_at = prev.last_full_sync_at;
      if (prev.sync_token !== undefined) out.sync_token = prev.sync_token;
      if (!dropPage) {
        out.window_started_at = windowStart;
        if (outcome.pageToken !== undefined) out.next_page_token = outcome.pageToken;
        if (incrementalToken !== undefined) out.page_sync_token = incrementalToken;
      }
      return out;
    }
  }
}

/**
 * Google expands a repeating event for decades, so the first import would queue thousands of them. Events
 * past the horizon are skipped, and when the horizon has come 30 days closer the next stretch is listed.
 * Returns the stretch to list, or null. A cursor that already synced without a horizon has everything.
 */
export function horizonStep(cursor: CalSyncCursor, now: string): { from: string; to: string } | null {
  if (!cursor.horizon) return null;
  const to = aheadUntil(now);
  return new Date(to).getTime() - new Date(cursor.horizon).getTime() >= 30 * DAY_MS ? { from: cursor.horizon, to } : null;
}

export function aheadUntil(now: string): string {
  return new Date(new Date(now).getTime() + CAL_AHEAD_DAYS * DAY_MS).toISOString();
}
