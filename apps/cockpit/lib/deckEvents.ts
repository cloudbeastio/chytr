/**
 * Client-side batching logger for the Cockpit swipe deck's interaction ledger
 * (`public.deck_events` — see (internal design doc)
 * §5). Zero React dependency — a plain module any component (SwipeDeck,
 * SwipeCard, SwipeDetail, DeckChat, CommandLauncher, ...) can import and call
 * into without prop-drilling a logger instance.
 *
 * Batching contract: queue in memory, auto-flush at 20 events OR every 5s OR
 * on `pagehide` via `navigator.sendBeacon` (best-effort, never blocks
 * navigation). The server dedupes retried batches on `event_uid`, so a flush
 * that partially lands and gets retried is safe to resend in full.
 */

/** Mirrors public.deck_events.event_type CHECK constraint. No `skip` member —
 * a scroll-past-skip is logged as a `verdict` event with verdict: 'skipped'. */
export const DECK_EVENT_TYPES = [
  "card_shown",
  "detail_opened",
  "section_view",
  "chip_click",
  "chat_question",
  "verdict",
  "undo",
  "snooze",
  "launcher_tap",
] as const;
export type DeckEventType = (typeof DECK_EVENT_TYPES)[number];

/** Mirrors public.deck_events.input_mode CHECK constraint. */
export const DECK_INPUT_MODES = ["swipe", "keyboard", "voice"] as const;
export type DeckInputMode = (typeof DECK_INPUT_MODES)[number];

/** Mirrors public.deck_events.verdict CHECK constraint (verdict-type events only). */
export const DECK_VERDICTS = [
  "approved",
  "rejected",
  "skipped",
  "snoozed",
  "autopass",
] as const;
export type DeckVerdict = (typeof DECK_VERDICTS)[number];

/**
 * Shape of one deck_events row, mirroring the table (see the migration for
 * the authoritative column list/comments). `event_uid` and `session_id` are
 * optional on the *input* to logDeckEvent — omit them and the logger fills
 * them in (a fresh crypto.randomUUID() per event; the current deck session id,
 * generated once and cached for the tab's lifetime). Pass them explicitly
 * only when replaying/testing a specific event.
 */
export interface DeckEventInput {
  event_uid?: string;
  session_id?: string;
  approval_id?: string | null;
  item_type?: string | null;
  event_type: DeckEventType;
  input_mode?: DeckInputMode;
  features?: Record<string, unknown> | null;
  score?: number | null;
  contributions?: Record<string, unknown> | null;
  weights_version?: string | null;
  rank?: number | null;
  session_pos?: number | null;
  /** e.g. { section, chip_id, dwell_ms, scroll_depth } — see migration comment. */
  detail?: Record<string, unknown> | null;
  /** chat_question utterance / voice-note transcript / verdict note. */
  text?: string | null;
  verdict?: DeckVerdict | null;
  latency_ms?: number | null;
  autopass_rule?: string | null;
  launcher_slug?: string | null;
}

/** Fully-resolved event as sent over the wire (event_uid/session_id/input_mode filled in). */
type QueuedDeckEvent = DeckEventInput &
  Required<Pick<DeckEventInput, "event_uid" | "session_id" | "input_mode">>;

const FLUSH_ENDPOINT = "/cockpit/api/deck/events";
const MAX_BATCH = 20; // auto-flush threshold
const MAX_POST_BATCH = 100; // server-side cap (route.ts) — chunk sends to respect it
const FLUSH_INTERVAL_MS = 5000;
const SESSION_STORAGE_KEY = "cb_deck_session_id";

let queue: QueuedDeckEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let cachedSessionId: string | null = null;
let pagehideBound = false;

function randomUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  // Fallback for environments without crypto.randomUUID (older WebViews).
  // Not cryptographically strong — fine for a client-side idempotency key.
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/** The current deck session id — one per tab-lifetime, cached in sessionStorage
 * so a reload within the same tab keeps grouping events under one session. */
export function getDeckSessionId(): string {
  if (cachedSessionId) return cachedSessionId;
  if (typeof window !== "undefined") {
    try {
      const stored = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
      if (stored) {
        cachedSessionId = stored;
        return cachedSessionId;
      }
    } catch {
      // sessionStorage unavailable (SSR, privacy mode) — fall through to a
      // fresh in-memory id for this call; not persisted across reloads.
    }
  }
  const id = randomUuid();
  cachedSessionId = id;
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.setItem(SESSION_STORAGE_KEY, id);
    } catch {
      // best-effort only
    }
  }
  bindPagehideFlush();
  return id;
}

function bindPagehideFlush(): void {
  if (pagehideBound || typeof window === "undefined") return;
  pagehideBound = true;
  window.addEventListener("pagehide", () => {
    void flushDeckEvents(true);
  });
}

function scheduleTimer(): void {
  if (flushTimer || typeof window === "undefined") return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushDeckEvents();
  }, FLUSH_INTERVAL_MS);
}

/**
 * Queue one deck event for the next batch flush. Fire-and-forget — never
 * awaited by callers, never throws. Auto-fills event_uid, session_id, and
 * input_mode (default 'swipe') when omitted.
 */
export function logDeckEvent(evt: DeckEventInput): void {
  const queued: QueuedDeckEvent = {
    ...evt,
    event_uid: evt.event_uid ?? randomUuid(),
    session_id: evt.session_id ?? getDeckSessionId(),
    input_mode: evt.input_mode ?? "swipe",
  };
  queue.push(queued);
  if (queue.length >= MAX_BATCH) {
    void flushDeckEvents();
  } else {
    scheduleTimer();
  }
}

/**
 * Flush the queue to POST /cockpit/api/deck/events. Chunks to MAX_POST_BATCH
 * per request (the server caps a batch at 100). Pass `useBeacon: true` on a
 * `pagehide`/unload path — uses `navigator.sendBeacon` (fire-and-forget,
 * survives page teardown) with a `fetch(..., { keepalive: true })` fallback
 * if sendBeacon is unavailable or refuses the payload (e.g. over its size cap).
 * Never throws; a failed flush re-queues its batch for the next attempt.
 */
export async function flushDeckEvents(useBeacon = false): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!queue.length) return;

  const chunks: QueuedDeckEvent[][] = [];
  while (queue.length) {
    chunks.push(queue.splice(0, MAX_POST_BATCH));
  }

  for (const batch of chunks) {
    const payload = JSON.stringify({ events: batch });
    try {
      if (useBeacon && typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
        // sendBeacon has no custom-header control in most browsers, so this
        // ships as text/plain rather than application/json — the server
        // route parses the raw body as JSON regardless of Content-Type for
        // exactly this reason (see route.ts).
        const blob = new Blob([payload], { type: "text/plain" });
        const accepted = navigator.sendBeacon(FLUSH_ENDPOINT, blob);
        if (accepted) continue;
        // sendBeacon refused (e.g. payload too large) — fall through to fetch.
      }
      await fetch(FLUSH_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
        keepalive: true,
      });
    } catch {
      // Network failure — re-queue this batch so the next timer/threshold
      // flush retries it. The server dedupes on event_uid, so a retry after
      // a partial success is safe.
      queue.unshift(...batch);
    }
  }
}
