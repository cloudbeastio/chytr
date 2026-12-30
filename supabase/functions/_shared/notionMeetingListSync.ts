/**
 * T####### — list-compare Notion meeting sync.
 *
 * Every Notion meeting note with a non-empty Summary, minus the page ids already
 * in public.activities (dashed + dashless, source_id + raw_payload), is saved.
 * The watermark no longer decides what is missed: a paused-then-resumed sync
 * finds every missing note on its next run, and a second run saves 0.
 * Saving creates no task — the capped drain (public.meeting_extract_drain) does.
 *
 * Kept from the window poll: the readiness quiet period (settle), the content
 * hash gate (existing activities refresh only on a Summary change), the twin
 * guard (inside notion_meeting_ingest_upsert; blank/generic titles never twins).
 *
 * T####### — row id vs block id. The database query returns ROW page ids, but
 * the 12/01 backfill (T#######) and older ingests saved some meetings under the
 * meeting-notes BLOCK id (the row's view-url). Before a row is treated as
 * missing, its top-level blocks are read and the meeting-notes block id is
 * checked too. A hit is present (never saved, never refreshed); a live run
 * stamps raw_payload.notion_row_page_id on that activity so the next run
 * matches it in SQL with no Notion call. A row whose block id could not be
 * read is not saved this run (deferred), so a lookup failure never mints a twin.
 * Pages titled VOID are skipped.
 *
 * Design: (internal design doc) §1.
 */

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { fetchBlockChildren, queryDatabase, type NotionPage } from "./notionApi.ts";
import {
  classifyMeetingReadiness,
  type MeetingCandidate,
  SUMMARY_PROP,
} from "./notionMeetingReadiness.ts";
import { checkMeetingDatabase, meetingDatabaseId, meetingSyncToken, MeetingSyncConfigError } from "./notionMeetingDatabase.ts";
import { meetingContentHash } from "./notionMeetingContentHash.ts";
import {
  blockText,
  findMeetingNotesBlock,
  type KnownPage,
  occurredAtFor,
  plainNotionId,
  planListCompare,
} from "./notionMeetingListCompare.ts";

export const DEFAULT_BLOCK_VERSION = "2025-09-03";
const BODY_CAP = 100_000;

export type ListSyncOptions = {
  dryRun?: boolean;            // default TRUE — report only, writes nothing
  settleMinutes?: number;      // default 8
  minSummaryChars?: number;    // default 1
  maxPages?: number;           // Notion query page cap (default 2000 pages)
  maxSavePerTick?: number;     // default 25 — first-enable burst cap (review §12 change 8)
  timeBudgetMs?: number;       // default 100_000
  fetchBody?: boolean;         // default true (live only)
  resolveBlockIds?: boolean;   // T#######: default true — check the meeting-notes block id of unknown rows
  maxBlockLookups?: number;    // T#######: default 300 per run
  blockVersion?: string;       // Notion-Version for block reads
  nowMs?: number;
  clockMs?: () => number;
  dbId?: string;
};

export type ListSyncReport = {
  ok: boolean;
  mode: "dry_run" | "live";
  strategy: "list_compare";
  scanned: number;
  ready: number;
  unready: { no_summary: number; settling: number; no_last_edited: number };
  missing_ready: number;             // ready notes absent from cb-main at the start of this run
  newest_missing_created_time: string | null;
  would_save: { notion_page_id: string; title: string | null; created_time: string | null; summary_chars: number }[];
  would_refresh: number;
  already_present: number;
  known_via_block: number;           // T#######: present under the meeting-notes block id
  voided: number;                    // T#######: titled VOID, skipped
  block_lookups: number;             // T#######: rows whose top-level blocks were read
  block_lookup_errors: number;
  block_aliases_stamped: number;     // T#######: live only
  deferred_by_block_lookup: number;  // T#######: block id unread → not saved this run
  tombstones: number;
  saved: number;
  tombstoned: number;                // saved as a duplicate-twin tombstone
  refreshed: number;
  save_errors: number;               // T#######: notes this run tried to save or refresh and could not
  deferred_by_cap: number;
  deferred_by_budget: number;
  block_title_found: number;
  block_title_unsupported: number;
  body_fetched: number;
  body_fetch_errors: number;
  truncated_list: boolean;
  partial: boolean;
  errors: string[];
};

async function knownPages(sb: SupabaseClient, ids: string[]): Promise<Map<string, KnownPage>> {
  const out = new Map<string, KnownPage>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await sb.rpc("notion_meeting_known_pages", { p_page_ids: ids.slice(i, i + 200) });
    if (error) throw new Error(`notion_meeting_known_pages: ${error.message}`);
    for (const r of (data ?? []) as KnownPage[]) out.set(r.notion_page_id, r);
  }
  return out;
}

type PageBody = { blockTitle: string | null; blockStatus: string; body: string | null };

/** Best effort: the meeting-notes block title and the note text (summary, notes, transcript). */
export async function fetchMeetingBody(
  token: string,
  pageId: string,
  version: string,
  topBlocks?: Record<string, unknown>[],
): Promise<PageBody> {
  const top = topBlocks
    ? { results: topBlocks }
    : await fetchBlockChildren(token, pageId, { notionVersion: version, maxPages: 2 });
  const info = findMeetingNotesBlock(top.results);
  const parts: string[] = [];
  const add = (label: string, text: string) => {
    const t = text.trim();
    if (t) parts.push(label ? `## ${label}\n${t}` : t);
  };
  if (info.status === "ok") {
    for (const [label, id] of [["Summary", info.childIds.summary], ["Notes", info.childIds.notes], ["Transcript", info.childIds.transcript]] as const) {
      if (!id) continue;
      const kids = await fetchBlockChildren(token, id, { notionVersion: version, maxPages: label === "Transcript" ? 10 : 3 });
      add(label, kids.results.map((b) => blockText(b)).filter(Boolean).join("\n"));
    }
  }
  // Anything written on the page itself, outside the Notetaker block.
  add(info.status === "ok" ? "Page" : "", top.results
    .filter((b) => !["meeting_notes", "transcription", "unsupported"].includes(String(b?.type)))
    .map((b) => blockText(b)).filter(Boolean).join("\n"));
  const body = parts.join("\n\n").slice(0, BODY_CAP);
  return { blockTitle: info.title, blockStatus: info.status, body: body || null };
}

export async function runMeetingListCompare(
  sb: SupabaseClient,
  opts: ListSyncOptions = {},
): Promise<ListSyncReport> {
  const dryRun = opts.dryRun !== false;
  const settleMinutes = opts.settleMinutes ?? 8;
  const minSummaryChars = opts.minSummaryChars ?? 1;
  const nowMs = opts.nowMs ?? Date.now();
  const clock = opts.clockMs ?? (() => Date.now());
  const startedAt = clock();
  const timeBudgetMs = opts.timeBudgetMs ?? 100_000;
  const maxSave = Math.max(0, Number(opts.maxSavePerTick ?? 25));
  const fetchBody = opts.fetchBody !== false;
  const resolveBlockIds = opts.resolveBlockIds !== false;
  const maxBlockLookups = Math.max(0, Number(opts.maxBlockLookups ?? 300));
  const version = opts.blockVersion ?? DEFAULT_BLOCK_VERSION;

  const report: ListSyncReport = {
    ok: true, mode: dryRun ? "dry_run" : "live", strategy: "list_compare",
    scanned: 0, ready: 0, unready: { no_summary: 0, settling: 0, no_last_edited: 0 },
    missing_ready: 0, newest_missing_created_time: null, would_save: [], would_refresh: 0,
    already_present: 0, known_via_block: 0, voided: 0, block_lookups: 0, block_lookup_errors: 0,
    block_aliases_stamped: 0, deferred_by_block_lookup: 0, tombstones: 0, saved: 0, tombstoned: 0, refreshed: 0, save_errors: 0,
    deferred_by_cap: 0, deferred_by_budget: 0, block_title_found: 0, block_title_unsupported: 0,
    body_fetched: 0, body_fetch_errors: 0, truncated_list: false, partial: false, errors: [],
  };

  let token: string;
  let pages: NotionPage[];
  try {
    token = await meetingSyncToken(sb);
    const dbId = await meetingDatabaseId(sb, opts.dbId);
    await checkMeetingDatabase(token, dbId);
    const res = await queryDatabase(token, dbId, {
      filter: { property: SUMMARY_PROP, rich_text: { is_not_empty: true } },
      sorts: [{ timestamp: "created_time", direction: "descending" }],
      page_size: 100,
    }, opts.maxPages ?? 2000);
    pages = res.pages;
    if (res.hasMore) { report.truncated_list = true; report.partial = true; }
  } catch (e) {
    if (e instanceof MeetingSyncConfigError) throw e;
    report.ok = false;
    report.errors.push(`notion_query: ${e instanceof Error ? e.message : String(e)}`);
    return report;
  }
  report.scanned = pages.length;

  const classified = pages
    .map((p) => classifyMeetingReadiness(p, nowMs, settleMinutes, minSummaryChars))
    .sort((a, b) => Date.parse(b.createdTime ?? "") - Date.parse(a.createdTime ?? ""));
  const hashes = new Map<string, string | null>();
  for (const c of classified) if (c.ready) hashes.set(plainNotionId(c.notionPageId), await meetingContentHash(c.summary));
  report.ready = hashes.size;

  let known: Map<string, KnownPage>;
  try {
    known = await knownPages(sb, [...new Set(classified.map((c) => plainNotionId(c.notionPageId)))]);
  } catch (e) {
    report.ok = false;
    report.errors.push(e instanceof Error ? e.message : String(e));
    return report;
  }

  const overBudget = () => clock() - startedAt >= timeBudgetMs;

  // T#######: rows not known by their own id — read their top-level blocks once
  // (reused for the body fetch) and check the meeting-notes block id too.
  let plan = planListCompare(classified, known, hashes);
  const topCache = new Map<string, Record<string, unknown>[]>();
  const blockIds = new Map<string, string>();   // row plain → block plain
  const blockLookedUp = new Set<string>();       // row plain ids whose blocks were read
  let lookupStoppedByBudget = false;
  if (resolveBlockIds && plan.toSave.length) {
    for (const c of plan.toSave) {
      if (blockLookedUp.size >= maxBlockLookups) break;
      if (overBudget()) { lookupStoppedByBudget = true; break; }
      const plain = plainNotionId(c.notionPageId);
      try {
        const top = await fetchBlockChildren(token, c.notionPageId, { notionVersion: version, maxPages: 2 });
        topCache.set(plain, top.results);
        blockLookedUp.add(plain);
        const id = findMeetingNotesBlock(top.results).blockId;
        if (id && plainNotionId(id) !== plain) blockIds.set(plain, plainNotionId(id));
      } catch (e) {
        report.block_lookup_errors += 1;
        if (report.errors.length < 20) report.errors.push(`blocks ${c.notionPageId}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    report.block_lookups = blockLookedUp.size;
    if (blockIds.size) {
      try {
        const byBlock = await knownPages(sb, [...new Set(blockIds.values())]);
        for (const [k, v] of byBlock) if (!known.has(k) || !known.get(k)?.activity_id) known.set(k, v);
      } catch (e) {
        report.ok = false;
        report.errors.push(e instanceof Error ? e.message : String(e));
        return report;
      }
      plan = planListCompare(classified, known, hashes, blockIds);
    }
  }
  report.known_via_block = plan.knownViaBlock;
  report.voided = plan.voided;
  report.unready = plan.unready;
  report.missing_ready = plan.toSave.length;
  report.newest_missing_created_time = plan.toSave[0]?.createdTime ?? null;
  report.already_present = plan.alreadyPresent;
  report.tombstones = plan.tombstones;
  report.would_refresh = plan.toRefresh.length;
  report.would_save = plan.toSave.slice(0, 200).map((c) => ({
    notion_page_id: c.notionPageId, title: c.title, created_time: c.createdTime, summary_chars: c.summaryLen,
  }));

  // T#######: a note whose blocks could not be read is not saved, so the run did not do its job.
  if (report.block_lookup_errors > 0) report.ok = false;

  if (dryRun) return report;

  const lastEdited = pages.reduce((m, p) => Math.max(m, Date.parse(p.last_edited_time ?? "") || 0), 0);

  // T#######: stamp the row id on the activity that holds the block id, so the
  // next run matches it in SQL (notion_meeting_known_pages reads it).
  const aliasPairs = [...blockIds.entries()]
    .filter(([, block]) => known.get(block)?.activity_id)
    .map(([row, block]) => ({ row_page_id: row, block_page_id: block }));
  if (aliasPairs.length) {
    try {
      const { data, error } = await sb.rpc("notion_meeting_stamp_row_alias", { p_pairs: aliasPairs });
      if (error) throw new Error(error.message);
      report.block_aliases_stamped = Number((data as { stamped?: number } | null)?.stamped ?? 0);
    } catch (e) {
      if (report.errors.length < 20) report.errors.push(`stamp_row_alias: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const upsert = async (c: MeetingCandidate, body: PageBody | null) => {
    const { data, error } = await sb.rpc("notion_meeting_ingest_upsert", {
      p_notion_page_id: c.notionPageId,
      p_summary: c.summary,
      p_occurred_at: occurredAtFor(c),
      p_title: c.title,
      p_tags: null,
      p_event_id: c.eventId,
      p_content_hash: hashes.get(plainNotionId(c.notionPageId)) ?? null,
      p_page_created_at: c.createdTime,
      p_backfill: false,
      p_extra: {
        notion_title: c.title ?? "",
        notion_block_title: body?.blockTitle ?? null,
        block_title_status: body?.blockStatus ?? null,
        notion_created_time: c.createdTime,
        notion_date: c.occurredAt,
        notion_url: `https://www.notion.so/${plainNotionId(c.notionPageId)}`,
      },
      p_body: body?.body ?? null,
    });
    if (error) throw new Error(error.message);
    return data as { saved?: boolean; inserted?: boolean; tombstoned?: boolean; gate?: string };
  };

  let attempted = 0;
  for (const c of plan.toSave) {
    if (resolveBlockIds && !blockLookedUp.has(plainNotionId(c.notionPageId))) {
      // Block id never read (lookup cap, budget or error): it may be saved under
      // that id already. Do not risk a twin — the next run retries.
      if (lookupStoppedByBudget && overBudget()) report.deferred_by_budget += 1;
      else report.deferred_by_block_lookup += 1;
      report.partial = true;
      continue;
    }
    if (attempted >= maxSave) { report.deferred_by_cap += 1; continue; }
    if (overBudget()) { report.deferred_by_budget += 1; report.partial = true; continue; }
    attempted += 1;
    let body: PageBody | null = null;
    if (fetchBody) {
      try {
        body = await fetchMeetingBody(token, c.notionPageId, version, topCache.get(plainNotionId(c.notionPageId)));
        if (body.blockTitle) report.block_title_found += 1;
        if (body.blockStatus === "unsupported") report.block_title_unsupported += 1;
        if (body.body) report.body_fetched += 1;
      } catch (e) {
        report.body_fetch_errors += 1;
        if (report.errors.length < 20) report.errors.push(`body ${c.notionPageId}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    try {
      const r = await upsert(c, body);
      if (r.saved || r.inserted) report.saved += 1;
      if (r.tombstoned) report.tombstoned += 1;
    } catch (e) {
      report.save_errors += 1;
      if (report.errors.length < 20) report.errors.push(`save ${c.notionPageId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  for (const c of plan.toRefresh) {
    if (overBudget()) { report.deferred_by_budget += 1; report.partial = true; continue; }
    try {
      const r = await upsert(c, null);
      if (r.gate === "content_changed") report.refreshed += 1;
    } catch (e) {
      report.save_errors += 1;
      if (report.errors.length < 20) report.errors.push(`refresh ${c.notionPageId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // T#######: a note that was not saved is a failed run, whatever else went through. The next run retries it.
  if (report.save_errors > 0) report.ok = false;

  try {
    await sb.from("notion_meeting_sync_state").update({
      ...(lastEdited > 0 ? { watermark: new Date(lastEdited).toISOString() } : {}),
      last_poll_at: new Date().toISOString(),
      last_poll_summary: {
        mode: report.mode, strategy: report.strategy, scanned: report.scanned, ready: report.ready,
        missing_ready: Math.max(0, report.missing_ready - report.saved - report.tombstoned),
        known_via_block: report.known_via_block, voided: report.voided,
        block_aliases_stamped: report.block_aliases_stamped,
        deferred_by_block_lookup: report.deferred_by_block_lookup,
        missing_ready_at_start: report.missing_ready,
        newest_missing_created_time: report.newest_missing_created_time,
        saved: report.saved, tombstoned: report.tombstoned, refreshed: report.refreshed,
        deferred_by_cap: report.deferred_by_cap, deferred_by_budget: report.deferred_by_budget,
        partial: report.partial, at: new Date().toISOString(),
      },
      updated_at: new Date().toISOString(),
    }).eq("only_row", true);
  } catch (e) {
    report.errors.push(`sync_state: ${e instanceof Error ? e.message : String(e)}`);
  }
  return report;
}
