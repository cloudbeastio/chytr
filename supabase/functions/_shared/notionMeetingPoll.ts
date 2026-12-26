/**
 * Readiness-gated Notion meeting poll (DB-SoT meeting lane, step 1).
 *
 * Spec: (internal design doc) §1
 * (readiness gate) + Rollout Phase 0/1.
 *
 * The one load-bearing constraint (the operator, 2026-07-29): Notion creates the meeting
 * page at meeting START (empty live-notes shell); the AI Notetaker writes the
 * Summary/transcript only at meeting END. So a page existing is NOT proof it is
 * ready to process — the poll gates on transcript-readiness:
 *
 *   ready  ==  Summary property NON-EMPTY   (primary signal, cheap property read)
 *          &&  page stable for >= settleMinutes   (half-written-page guard)
 *
 * Ingestion state is presence in `activities` (server-side, via
 * notion_meeting_ingest_upsert), NOT the watermark. The watermark is only a
 * query-window optimization; a started-then-finished note re-surfaces when its
 * transcript lands (last_edited_time bumps) and is ingested on a later pass.
 *
 * T####### (2026-11-12 burst): last_edited_time alone is NOT new work. A Date /
 * Meeting name bulk edit bumps it on hundreds of old pages. Each ready page now
 * carries a content hash (Summary, normalised — notionMeetingContentHash.ts);
 * the poll skips pages whose hash matches notion_meeting_content_state, and the
 * upsert RPC mints extract work only on Summary first-ready or a hash change.
 * The poll also runs under a time budget and checkpoints its watermark, so an
 * edge timeout can no longer leave last_poll_at / watermark stuck.
 *
 * This module is pure/injectable so the readiness classifier is unit-tested
 * (the started-vs-finished adversarial case) with no network.
 */

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { queryDatabase, type NotionPage } from "./notionApi.ts";
import {
  classifyMeetingReadiness,
  type MeetingCandidate,
  MEETING_NOTES_DB_ID_DEFAULT,
} from "./notionMeetingReadiness.ts";
import { getIntegrationSecret } from "./integrationSecret.ts";
import { meetingContentHash, plainNotionPageId } from "./notionMeetingContentHash.ts";

// Re-export the readiness surface so existing importers keep one entry point.
export {
  classifyMeetingReadiness,
  type MeetingCandidate,
  MEETING_NOTES_DB_ID_DEFAULT,
  type ReadinessReason,
  SUMMARY_PROP,
  DATE_PROP,
  TITLE_PROP,
  EVENT_ID_PROPS,
  CALENDAR_MATCH_PROP,
} from "./notionMeetingReadiness.ts";

export type PollOptions = {
  dryRun?: boolean; // default TRUE — report only, no activities written (paused-safe)
  dispatch?: boolean; // leftover hook for tests; prod poll is upsert-only
  settleMinutes?: number; // default 8 (~5–10 min window, design §1)
  lookbackHours?: number; // hard floor on the query window (default 72h)
  // Soft-watermark lookback buffer. T#######: default 0.25h (was 24h). A 24h
  // buffer re-scanned every bulk-edited page for a full day; settling pages
  // are now held behind the watermark clamp instead, so the buffer only covers
  // clock skew and Notion's minute-rounded last_edited_time.
  watermarkBufferHours?: number;
  maxPages?: number; // T#######: Notion query page cap (default 2000; was a hard 500)
  minSummaryChars?: number; // default 1 — any non-empty summary counts as ready
  nowMs?: number; // injectable clock for tests
  dbId?: string;
  // Throttle cap: max meetings to DISPATCH per run (upserts+dispatches). A note
  // already in activities (dedup no-op) does NOT count against this — the cap is
  // spent only on actual new work. Unset/0 = no cap. Used during the throttled
  // un-pause (the operator, 2026-07-29) so a backlog drains one meeting per tick end-to-end.
  maxDispatch?: number;
  // T#######: a page with no activity whose meeting (Date, else page
  // created_time) is older than this is baselined, not ingested. Default =
  // lookbackHours. 0 = no age guard.
  maxAgeHours?: number;
  // T#######: deliberate backfill — bypasses the content gate and age guard
  // (pre-T####### behaviour). Never set by the cron.
  backfill?: boolean;
  // T#######: stop processing after this many ms (from the start of the pass)
  // and checkpoint, well under the ~150s edge wall clock. Default 100_000.
  timeBudgetMs?: number;
  // T#######: write the watermark every N processed RPC calls. Default 25.
  checkpointEvery?: number;
  // injectable wall clock for the time budget (tests)
  clockMs?: () => number;
};

export type PollReport = {
  ok: boolean;
  mode: "dry_run" | "live";
  since: string;
  scanned: number;
  ready: number;
  unready: { no_summary: number; settling: number; no_last_edited: number };
  candidates: MeetingCandidate[]; // ready ones (report caps detail)
  upserted: number;                  // fresh Notion inserts (new activity minted)
  needs_extraction: number;          // existing activity, never DB-extracted → work item minted here
  already_present: number;           // fully deduped (activity exists AND has extraction_run_id)
  duplicates: number;                // T#######: page is a second capture of an already-processed meeting (tombstoned, never dispatched)
  dispatched: number;
  throttled: number;                 // deferred by maxDispatch cap this tick
  max_dispatch: number | null;       // the cap in effect (null = uncapped)
  watermark_advanced_to: string | null;
  // T####### content gate
  unchanged: number;                 // ready page, same content hash → skipped (no RPC or RPC gate=unchanged)
  baselined: number;                 // first hash for an already-ingested or historical page → recorded, nothing minted
  content_changed: number;           // Summary hash changed since last seen
  changed_after_extraction: number;  // hash changed on an already-extracted meeting — flagged, not re-extracted
  changed_before_extraction: number; // hash changed on an existing, never-extracted activity — content refreshed, flagged, no work item minted
  partial: boolean;                  // stopped at the time budget; next tick resumes from the checkpoint
  processed: number;                 // pages handled before stopping
  checkpoints: number;               // watermark writes during the pass
  errors: string[];
};

type UpsertResult = {
  activity_id: string;
  inserted: boolean;
  needs_extraction?: boolean;   // NEW (2026-07-29): existing activity, never DB-extracted → queue anyway
  already_extracted: boolean;
  work_item_id: string | null;
  notion_page_id: string;
  duplicate_of?: string | null; // T#######: the already-processed meeting this page duplicates
  tombstoned?: boolean;         // T#######: true on the call that recorded the tombstone
  gate?: string;                // T#######: first_ready | content_changed | unchanged | baseline_* | backfill | no_summary | tombstone
  minted?: boolean;             // T#######: this call created (or found open) extract work as new work
  content_changed_after_extraction?: boolean;
  content_changed_before_extraction?: boolean; // T####### bounce #2: refreshed + flagged, never a work item
};

export type DispatchFn = (workItemId: string, activityId: string) => Promise<void>;

async function readWatermark(sb: SupabaseClient): Promise<string | null> {
  const { data } = await sb
    .from("notion_meeting_sync_state")
    .select("watermark")
    .eq("only_row", true)
    .maybeSingle();
  return (data as { watermark: string | null } | null)?.watermark ?? null;
}

/**
 * T#######: known content hashes for these pages, in one round trip per 200.
 * Any failure → empty map (the RPC still gates server-side; this is only the
 * fast path that keeps a 500-page bulk edit under the edge timeout).
 */
async function knownContentHashes(
  sb: SupabaseClient,
  plainIds: string[],
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  try {
    for (let i = 0; i < plainIds.length; i += 200) {
      const chunk = plainIds.slice(i, i + 200);
      const { data, error } = await sb
        .from("notion_meeting_content_state")
        .select("notion_page_id, content_hash")
        .in("notion_page_id", chunk);
      if (error) return new Map();
      for (const r of (data ?? []) as { notion_page_id: string; content_hash: string | null }[]) {
        out.set(r.notion_page_id, r.content_hash);
      }
    }
  } catch {
    return new Map();
  }
  return out;
}

async function writeWatermark(
  sb: SupabaseClient,
  watermark: string | null,
  summary: Record<string, unknown>,
): Promise<void> {
  await sb
    .from("notion_meeting_sync_state")
    .update({
      ...(watermark ? { watermark } : {}),
      last_poll_at: new Date().toISOString(),
      last_poll_summary: summary,
      updated_at: new Date().toISOString(),
    })
    .eq("only_row", true);
}

async function meetingToken(sb: SupabaseClient): Promise<string> {
  const t = await getIntegrationSecret(sb, "notion", "token");
  if (!t) throw new Error("NOTION_INTEGRATION_TOKEN not set");
  return t;
}

/**
 * Run one poll pass. Injectable `dispatch` so the event-mint path (step 2)
 * and tests can substitute; when omitted, mint is skipped (upsert-only).
 */
export async function runMeetingPoll(
  sb: SupabaseClient,
  opts: PollOptions = {},
  dispatch?: DispatchFn,
): Promise<PollReport> {
  const dryRun = opts.dryRun !== false; // default true
  const doDispatch = opts.dispatch === true && !!dispatch;
  const settleMinutes = opts.settleMinutes ?? 8;
  const lookbackHours = opts.lookbackHours ?? 72;
  const bufferHours = opts.watermarkBufferHours ?? 0.25;
  const minSummaryChars = opts.minSummaryChars ?? 1;
  const nowMs = opts.nowMs ?? Date.now();
  const dbId = opts.dbId ?? Deno.env.get("NOTION_MEETING_NOTES_DB_ID") ?? MEETING_NOTES_DB_ID_DEFAULT;
  const maxDispatch = Math.max(0, Number(opts.maxDispatch ?? 0));  // 0 = uncapped
  const maxAgeHours = opts.maxAgeHours ?? lookbackHours;
  const backfill = opts.backfill === true;
  const clock = opts.clockMs ?? (() => Date.now());
  const startedAt = clock();
  const timeBudgetMs = opts.timeBudgetMs ?? 100_000;
  const checkpointEvery = Math.max(1, Number(opts.checkpointEvery ?? 25));

  const report: PollReport = {
    ok: true,
    mode: dryRun ? "dry_run" : "live",
    since: "",
    scanned: 0,
    ready: 0,
    unready: { no_summary: 0, settling: 0, no_last_edited: 0 },
    candidates: [],
    upserted: 0,
    needs_extraction: 0,
    already_present: 0,
    duplicates: 0,
    dispatched: 0,
    throttled: 0,  // ready+new notes deferred by maxDispatch — next tick picks them up
    max_dispatch: maxDispatch || null,
    watermark_advanced_to: null,
    unchanged: 0,
    baselined: 0,
    content_changed: 0,
    changed_after_extraction: 0,
    changed_before_extraction: 0,
    partial: false,
    processed: 0,
    checkpoints: 0,
    errors: [],
  };

  // window: max(watermark - buffer, now - lookback). The lookback floor makes
  // the poll self-healing even if the watermark is stale/wrong.
  const wm = await readWatermark(sb);
  const floorMs = nowMs - lookbackHours * 3600_000;
  let sinceMs = floorMs;
  if (wm) {
    const wmMs = Date.parse(wm) - bufferHours * 3600_000;
    if (Number.isFinite(wmMs)) sinceMs = Math.max(floorMs, wmMs);
  }
  const since = new Date(sinceMs).toISOString();
  report.since = since;

  let pages: NotionPage[];
  try {
    const res = await queryDatabase(await meetingToken(sb), dbId, {
      filter: {
        timestamp: "last_edited_time",
        last_edited_time: { on_or_after: since },
      },
      sorts: [{ timestamp: "last_edited_time", direction: "ascending" }],
      page_size: 100,
    }, opts.maxPages ?? 2000);
    pages = res.pages;
    // T#######: a truncated read is a partial pass — the watermark only covers
    // what we actually saw (pages are ascending), so the next tick continues.
    if (res.hasMore) report.partial = true;
  } catch (e) {
    report.ok = false;
    report.errors.push(`notion_query: ${e instanceof Error ? e.message : String(e)}`);
    return report;
  }

  report.scanned = pages.length;
  let maxEditedMs = wm ? Date.parse(wm) : 0;
  // Under maxDispatch throttling, we MUST NOT advance the watermark past a
  // ready+new note we deferred — else it silently drops from the backlog. Track
  // the earliest deferred note's edit time and cap the watermark before it.
  // T#######: a page left unprocessed at the time budget is "deferred" too.
  let earliestThrottledMs = Infinity;

  // T#######: hash every ready page up front; one query fetches what we knew.
  const classified = pages.map((page) => classifyMeetingReadiness(page, nowMs, settleMinutes, minSummaryChars));
  const hashes = new Map<string, string | null>();
  for (const c of classified) {
    if (c.ready) hashes.set(c.notionPageId, await meetingContentHash(c.summary));
  }
  const known = dryRun || backfill
    ? new Map<string, string | null>()
    : await knownContentHashes(sb, [...hashes.keys()].map(plainNotionPageId));

  // The watermark we may safely persist right now (never past a deferred page).
  const safeWatermark = (): string | null => {
    if (dryRun || maxEditedMs <= 0) return null;
    let effective = maxEditedMs;
    if (Number.isFinite(earliestThrottledMs)) effective = Math.min(effective, earliestThrottledMs - 1);
    return effective > 0 ? new Date(effective).toISOString() : null;
  };
  let rpcCalls = 0;

  for (const c of classified) {
    const editedMs = c.lastEditedTime ? Date.parse(c.lastEditedTime) : NaN;

    // T#######: time budget. Pages arrive sorted by last_edited_time ascending,
    // so everything from here on is deferred to the next tick; the watermark is
    // clamped just before this page.
    if (!dryRun && clock() - startedAt >= timeBudgetMs) {
      report.partial = true;
      if (Number.isFinite(editedMs) && editedMs < earliestThrottledMs) earliestThrottledMs = editedMs;
      break;
    }
    report.processed += 1;

    if (Number.isFinite(editedMs) && editedMs > maxEditedMs) maxEditedMs = editedMs;
    if (!c.ready) {
      report.unready[c.reason as "no_summary" | "settling" | "no_last_edited"] += 1;
      // T#######: a settling page (Summary present, edited < settleMinutes ago)
      // is not re-edited when it settles, so hold the watermark before it.
      // (A no_summary page IS re-edited when its Summary lands.)
      if (c.reason === "settling" && Number.isFinite(editedMs) && editedMs < earliestThrottledMs) {
        earliestThrottledMs = editedMs;
      }
      continue;
    }
    report.ready += 1;
    if (report.candidates.length < 50) report.candidates.push(c);

    if (dryRun) continue;

    const hash = hashes.get(c.notionPageId) ?? null;
    const plain = plainNotionPageId(c.notionPageId);
    // T####### fast path: same content as last time → a property-only edit.
    if (hash && known.has(plain) && known.get(plain) === hash) {
      report.unchanged += 1;
      report.already_present += 1;
      continue;
    }

    try {
      const { data, error } = await sb.rpc("notion_meeting_ingest_upsert", {
        p_notion_page_id: c.notionPageId,
        p_summary: c.summary,
        p_occurred_at: c.occurredAt,
        p_title: c.title,
        p_tags: null,
        p_event_id: c.eventId,
        p_content_hash: hash,
        p_page_created_at: c.createdTime,
        p_max_age_hours: maxAgeHours,
        p_backfill: backfill,
      });
      if (error) throw new Error(error.message);
      const r = data as UpsertResult;
      // T#######: `minted` is the server's word on new work. Older RPC
      // payloads (no `minted`) fall back to the pre-gate rule.
      const dispatchable = typeof r.minted === "boolean"
        ? r.minted
        : (r.inserted || r.needs_extraction === true);
      if (r.inserted) report.upserted += 1;
      if (!r.inserted && dispatchable) report.needs_extraction += 1;
      if (!r.inserted && !dispatchable) report.already_present += 1;
      if (r.tombstoned === true) report.duplicates += 1;
      if (r.gate === "unchanged") report.unchanged += 1;
      if (r.gate === "baseline_existing" || r.gate === "baseline_historical") report.baselined += 1;
      if (r.gate === "content_changed") report.content_changed += 1;
      if (r.content_changed_after_extraction === true) {
        report.changed_after_extraction += 1;
        report.errors.push(`content_changed_after_extraction ${c.notionPageId}: activity ${r.activity_id} not re-extracted`);
      }
      if (r.content_changed_before_extraction === true) {
        report.changed_before_extraction += 1;
        report.errors.push(`content_changed_before_extraction ${c.notionPageId}: activity ${r.activity_id} refreshed, no work item minted`);
      }

      if (dispatchable) {
        // THROTTLE: at cap, defer dispatch. The activity + work_item already
        // exist so the note re-surfaces naturally next tick (watermark clamp).
        if (maxDispatch > 0 && report.dispatched >= maxDispatch) {
          report.throttled += 1;
          if (Number.isFinite(editedMs) && editedMs < earliestThrottledMs) {
            earliestThrottledMs = editedMs;
          }
          continue;
        }
        if (doDispatch && r.activity_id && dispatch) {
          try {
            await dispatch(r.work_item_id ?? "", r.activity_id);
            report.dispatched += 1;
          } catch (de) {
            report.errors.push(`dispatch ${c.notionPageId}: ${de instanceof Error ? de.message : String(de)}`);
          }
        }
      }
    } catch (e) {
      report.errors.push(`upsert ${c.notionPageId}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      rpcCalls += 1;
      // T####### checkpoint: a hard kill after this point still leaves the
      // watermark and last_poll_at moved forward.
      if (rpcCalls % checkpointEvery === 0) {
        try {
          await writeWatermark(sb, safeWatermark(), {
            mode: report.mode, partial: true, processed: report.processed,
            upserted: report.upserted, unchanged: report.unchanged, at: new Date().toISOString(),
          });
          report.checkpoints += 1;
        } catch (e) {
          report.errors.push(`checkpoint: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
  }

  // advance the watermark FORWARD only (design §1: never regress; the
  // activities-presence dedup — not the watermark — is what prevents re-ingest).
  // In dry-run we do NOT advance (nothing was ingested; a later live run must
  // still see these pages). Under throttle: never advance past a deferred note.
  // clamp to 1ms before the earliest deferred so next tick re-sees it
  const advancedTo = safeWatermark();
  try {
    await writeWatermark(sb, advancedTo, {
      mode: report.mode,
      scanned: report.scanned,
      ready: report.ready,
      upserted: report.upserted,
      dispatched: report.dispatched,
      unchanged: report.unchanged,
      baselined: report.baselined,
      content_changed: report.content_changed,
      partial: report.partial,
      processed: report.processed,
      at: new Date().toISOString(),
    });
    report.watermark_advanced_to = advancedTo;
  } catch (e) {
    report.errors.push(`watermark: ${e instanceof Error ? e.message : String(e)}`);
  }

  return report;
}
