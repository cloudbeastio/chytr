import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import {
  DECK_EVENT_TYPES,
  DECK_INPUT_MODES,
  DECK_VERDICTS,
  type DeckEventType,
  type DeckInputMode,
  type DeckVerdict,
} from "@/lib/deckEvents";

/**
 * POST /cockpit/api/deck/events — batched write path for the swipe deck's
 * interaction ledger (public.deck_events). See
 * (internal design doc) §5 and
 * the migration (earlier migration) for the schema/RLS contract.
 *
 * Body: { events: DeckEventInput[] }, capped at MAX_EVENTS per request (the
 * client logger in lib/deckEvents.ts already chunks to this size).
 *
 * Body-parsing note: the client's pagehide flush uses
 * `navigator.sendBeacon`, which in most browsers cannot set a custom
 * Content-Type and ships the payload as `text/plain`. This route therefore
 * always reads the raw request body as text and JSON.parses it itself,
 * rather than calling `request.json()` (which would behave identically here
 * in practice, since Fetch's `.json()` doesn't actually gate on the
 * Content-Type header — but reading raw text first lets us return a clean
 * "malformed JSON" error instead of an opaque parse exception either way).
 *
 * Auth: session-gated via requireUser() (same pattern as /cockpit/api/approvals).
 * `owner_user_id` is ALWAYS stamped server-side from the authed session — the
 * client never sends it and any client-supplied value is ignored. This is
 * the same trust boundary as resolveApproval()/resolveApprovals() in
 * lib/cbmain.ts: the caller's Supabase session JWT, not a client-asserted id,
 * is what RLS checks against.
 *
 * Dedupe: insert is an upsert on `event_uid` with `ignoreDuplicates: true`
 * (ON CONFLICT (event_uid) DO NOTHING), so a retried batch (flaky mobile
 * network, a sendBeacon fallback to fetch) silently no-ops on rows that
 * already landed instead of double-counting them in the Stage-B training
 * aggregate (design doc REVIEW-FIX #12).
 */

const MAX_EVENTS = 100;

const EVENT_TYPE_SET = new Set<string>(DECK_EVENT_TYPES);
const INPUT_MODE_SET = new Set<string>(DECK_INPUT_MODES);
const VERDICT_SET = new Set<string>(DECK_VERDICTS);

type SkipReason = { event_uid: string | null; reason: string };

type DeckEventRow = {
  event_uid: string;
  session_id: string;
  approval_id: string | null;
  item_type: string | null;
  owner_user_id: string;
  event_type: DeckEventType;
  input_mode: DeckInputMode;
  features: unknown;
  score: number | null;
  contributions: unknown;
  weights_version: string | null;
  rank: number | null;
  session_pos: number | null;
  detail: unknown;
  text: string | null;
  verdict: DeckVerdict | null;
  latency_ms: number | null;
  autopass_rule: string | null;
  launcher_slug: string | null;
};

function isUuidish(v: unknown): v is string {
  // Lenient check (not a strict RFC4122 regex) — the DB column is `uuid`
  // typed, so a genuinely malformed value fails at insert time anyway and
  // surfaces as a per-row skip via the Supabase error path below. This just
  // catches the common "missing/blank/wrong-type" client bugs early.
  return typeof v === "string" && v.trim().length >= 8;
}

function toNullableString(v: unknown): string | null {
  return typeof v === "string" && v.length ? v : null;
}

function toNullableNumber(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function toNullableJson(v: unknown): unknown {
  return v === undefined ? null : v;
}

/**
 * Validate + normalize one client-supplied event into an insertable row.
 * Returns either { row } or { skip: reason } — never throws.
 */
function normalizeEvent(
  raw: unknown,
  ownerUserId: string,
): { row: DeckEventRow } | { skip: SkipReason } {
  if (!raw || typeof raw !== "object") {
    return { skip: { event_uid: null, reason: "event is not an object" } };
  }
  const e = raw as Record<string, unknown>;
  const event_uid = typeof e.event_uid === "string" ? e.event_uid : null;

  if (!isUuidish(event_uid)) {
    return { skip: { event_uid, reason: "missing or invalid event_uid" } };
  }
  if (!isUuidish(e.session_id)) {
    return { skip: { event_uid, reason: "missing or invalid session_id" } };
  }
  const event_type = typeof e.event_type === "string" ? e.event_type : "";
  if (!EVENT_TYPE_SET.has(event_type)) {
    return { skip: { event_uid, reason: `invalid event_type: ${event_type || "(empty)"}` } };
  }
  const input_mode = typeof e.input_mode === "string" && e.input_mode.length ? e.input_mode : "swipe";
  if (!INPUT_MODE_SET.has(input_mode)) {
    return { skip: { event_uid, reason: `invalid input_mode: ${input_mode}` } };
  }
  let verdict: string | null = toNullableString(e.verdict);
  if (verdict !== null && !VERDICT_SET.has(verdict)) {
    return { skip: { event_uid, reason: `invalid verdict: ${verdict}` } };
  }
  if (e.approval_id !== undefined && e.approval_id !== null && !isUuidish(e.approval_id)) {
    return { skip: { event_uid, reason: "invalid approval_id" } };
  }

  const row: DeckEventRow = {
    event_uid: event_uid as string,
    session_id: e.session_id as string,
    approval_id: toNullableString(e.approval_id),
    item_type: toNullableString(e.item_type),
    owner_user_id: ownerUserId, // server-stamped — never trust the client value
    event_type: event_type as DeckEventType,
    input_mode: input_mode as DeckInputMode,
    features: toNullableJson(e.features),
    score: toNullableNumber(e.score),
    contributions: toNullableJson(e.contributions),
    weights_version: toNullableString(e.weights_version),
    rank: toNullableNumber(e.rank),
    session_pos: toNullableNumber(e.session_pos),
    detail: toNullableJson(e.detail),
    text: toNullableString(e.text),
    verdict: verdict as DeckVerdict | null,
    latency_ms: toNullableNumber(e.latency_ms),
    autopass_rule: toNullableString(e.autopass_rule),
    launcher_slug: toNullableString(e.launcher_slug),
  };
  return { row };
}

async function readBeaconSafeJson(request: Request): Promise<unknown> {
  const raw = await request.text();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined; // sentinel: malformed JSON (distinct from "empty body")
  }
}

export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const body = await readBeaconSafeJson(request);
  if (body === undefined) {
    return jsonErr("malformed JSON body");
  }
  const events = (body as { events?: unknown } | null)?.events;
  if (!Array.isArray(events) || events.length === 0) {
    return jsonErr("body must be { events: DeckEventInput[] } with at least one event");
  }
  if (events.length > MAX_EVENTS) {
    return jsonErr(`too many events in one batch (max ${MAX_EVENTS})`);
  }

  const rows: DeckEventRow[] = [];
  const skipped: SkipReason[] = [];
  for (const raw of events) {
    const result = normalizeEvent(raw, auth.user.id);
    if ("skip" in result) {
      skipped.push(result.skip);
    } else {
      rows.push(result.row);
    }
  }

  if (rows.length === 0) {
    return jsonOk({ ok: true, inserted: 0, skipped });
  }

  try {
    // Upsert-ignore on event_uid: retried batches (flaky network, the
    // sendBeacon->fetch fallback) dedupe silently instead of double-writing.
    // No `.select()` chained beyond event_uid — we only need it back to know
    // which rows actually landed vs. hit the ON CONFLICT DO NOTHING path.
    const { data, error } = await auth.sb
      .from("deck_events")
      .upsert(rows, { onConflict: "event_uid", ignoreDuplicates: true })
      .select("event_uid");
    if (error) throw error;

    const insertedIds = new Set((data ?? []).map((r: { event_uid: string }) => r.event_uid));
    for (const row of rows) {
      if (!insertedIds.has(row.event_uid)) {
        skipped.push({ event_uid: row.event_uid, reason: "duplicate (already recorded)" });
      }
    }
    return jsonOk({ ok: true, inserted: insertedIds.size, skipped });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
