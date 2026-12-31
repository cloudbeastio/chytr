/**
 * Gmail poll cursor for google-sync (T#######).
 *
 * Pure: no Deno, no network. google-sync calls these two functions; the node
 * test (tests/google-sync-gmail-cursor.test.mjs) exercises them directly.
 *
 * The rule: `last_full_sync_at` (the `after:` watermark) only moves forward
 * after a page loop that consumed every page without an error. Before this
 * module, a failed `threads.list` broke the loop with no saved page token, and
 * the cursor advanced to "now" anyway — so the failed window of mail was
 * skipped for good.
 *
 * The watermark is the time the window STARTED, not the time it finished, so
 * mail that arrives while a multi-run backfill is paginating is picked up by
 * the next window instead of falling between the two.
 */

export type GmailSyncCursor = {
  last_poll_at?: string;
  /** `after:` watermark. Moves only on a fully consumed window. */
  last_full_sync_at?: string;
  /** Resume token for a window that ran out of time budget. */
  next_page_token?: string;
  /** When the window being paginated started (set on the first page). */
  window_started_at?: string;
  enqueued?: number;
  /** Last list error (status + snippet), kept until a clean window. */
  last_error?: string;
  last_error_at?: string;
  /** GoogleErrorCode of last_error; the Integrations screen turns it into an instruction. */
  last_error_code?: string;
};

export type GmailLoopOutcome =
  /** Every page consumed. */
  | { kind: "complete"; enqueued: number }
  /** Time budget hit; resume from `pageToken` next run. */
  | { kind: "budget"; enqueued: number; pageToken: string | undefined }
  /** threads.list failed; `pageToken` is the page that failed. */
  | { kind: "error"; enqueued: number; pageToken: string | undefined; error: string; code?: string };

/** The first import starts this many days back (T#######). It used to ask for the whole mailbox. */
export const GMAIL_FIRST_IMPORT_DAYS = 30;

/** Start of the window being listed: an earlier run's when a page token is being resumed. */
function windowStart(cursor: GmailSyncCursor, runStartedAt: string): string {
  return cursor.next_page_token && cursor.window_started_at ? cursor.window_started_at : runStartedAt;
}

/**
 * The Gmail search query for this window. It depends only on the watermark (or, on the first import, on
 * when the window started). Neither moves while a window is paginated, so a resumed page token is always
 * sent with the same `q` it was issued for.
 */
export function gmailQuery(cursor: GmailSyncCursor, runStartedAt: string): string {
  const mark = cursor.last_full_sync_at ? new Date(cursor.last_full_sync_at).getTime() : NaN;
  const t = Number.isFinite(mark)
    ? mark
    : new Date(windowStart(cursor, runStartedAt)).getTime() - GMAIL_FIRST_IMPORT_DAYS * 86_400_000;
  return `after:${Math.floor(t / 1000)}`;
}

/** Cursor to persist after one run's page loop. */
export function nextGmailCursor(
  prev: GmailSyncCursor,
  outcome: GmailLoopOutcome,
  runStartedAt: string,
  now: string,
): GmailSyncCursor {
  const startedAt = windowStart(prev, runStartedAt);

  if (outcome.kind === "complete") {
    return {
      last_poll_at: now,
      enqueued: outcome.enqueued,
      last_full_sync_at: startedAt,
    };
  }

  const keep: GmailSyncCursor = {
    last_poll_at: now,
    enqueued: outcome.enqueued,
    window_started_at: startedAt,
    ...(prev.last_full_sync_at ? { last_full_sync_at: prev.last_full_sync_at } : {}),
    ...(outcome.pageToken ? { next_page_token: outcome.pageToken } : {}),
  };

  if (outcome.kind === "error") {
    keep.last_error = outcome.error.slice(0, 300);
    keep.last_error_at = now;
    keep.last_error_code = outcome.code ?? "other";
    // The saved token failed on its first use this run (no progress): it may
    // have expired, and retrying it forever would wedge the mailbox. Drop it
    // and restart the window from the unchanged watermark. Re-listing threads
    // is safe: ingestion upserts activities on (source, source_id = thread id).
    if (outcome.pageToken && outcome.pageToken === prev.next_page_token) {
      delete keep.next_page_token;
      delete keep.window_started_at;
    }
  }
  return keep;
}
