/**
 * Ops-tab helpers over cockpit_data + queue/notification RPCs.
 * Kept separate from cbmain.ts to limit churn on the core seam.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AgentRuntime } from "@/lib/cbmain";
import { getCockpitData, listAgentRuntimes } from "@/lib/cbmain";
import {
  loadRelatedWork,
  loadRelatedWorkOne,
  relatedWorkKey,
  singularLinkType,
  type RelatedWork,
  type RelatedWorkActivity,
} from "@/lib/relatedWork";
import { extractExecutiveSummary } from "@/lib/timelineFormat";
import {
  attachMeetingLifecycles,
  type MeetingLifecycle,
} from "@/lib/timelineLifecycle";

type Sb = SupabaseClient;

function errMsg(error: { message?: string } | null, fallback: string): string {
  return error?.message || fallback;
}

function asArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export type TimelineRelated = {
  type?: string;
  id?: string;
  name?: string;
  label?: string;
};

export type TimelineItem = {
  id: string;
  type?: string | null;
  source?: string | null;
  source_id?: string | null;
  occurred_at?: string | null;
  summary?: string | null;
  content_preview?: string | null;
  /** Short plain/markdown summary for the card body (enriched in getTimeline). */
  executive_summary?: string | null;
  metadata?: Record<string, unknown> | null;
  related?: TimelineRelated[] | null;
  domain?: string | null;
  /** Open tasks / pending approvals / open comments (enriched in getTimeline). */
  work?: RelatedWork | null;
  /** Decision-first meeting sections (approvals → invite). */
  lifecycle?: MeetingLifecycle | null;
};

/**
 * Fused timeline card (D9 — `timeline.fused` in `cockpit_data`, migration
 * (earlier migration), extended by the arm-C
 * "completeness" migration — see
 * `(internal design doc)`).
 * One row per calendar event/thread:
 * - `merged` — a brief and its matched meeting joined into one card.
 * - `call-only` — a held meeting with no brief.
 * - `brief-only` — a brief with no held call yet.
 * - `gap` — arm C: a real calendar event with neither a brief nor a meeting
 *   note. `gap_reason` distinguishes a past no-record gap from a future
 *   unbriefed gap; `brief`/`meeting` are both null on a gap row.
 * - `held-stub` — a filler meeting-note (`stub: true`) created from a Gap
 *   card action, proving the call existed but still carrying no real body
 *   (design doc §2/§6.1). Distinct from `merged`/`call-only` so it keeps
 *   counting as open capture debt until a real body lands.
 * `gap_event_id` is the calendar event id backing a `gap` row (arm C) — the
 * identity a Gap action POSTs to `/api/gap-action` so the proposal can be
 * traced back to the exact calendar event. Absent on non-gap rows and on an
 * older RPC that hasn't shipped the arm-C `event_id` column yet.
 * Absent from the RPC payload on an older DB (pre-D9) — callers must treat
 * "key missing" and "empty array" as distinct signals (see `getTimeline`
 * below).
 */
export type FusedItem = {
  occurred_at: string | null;
  title: string;
  domain: string | null;
  fusion_status: "merged" | "call-only" | "brief-only" | "gap" | "held-stub";
  /** Set only when `fusion_status === "gap"`. */
  gap_reason?: "no-record" | "needs-brief";
  /** Set only when `fusion_status === "gap"` (arm C's backing calendar event id). */
  gap_event_id?: string | null;
  chips: string[];
  brief: {
    activity_id: string;
    wiki_path: string | null;
    brief_status: string | null;
  } | null;
  meeting: {
    activity_id: string;
    wiki_path: string | null;
  } | null;
  /** Decision-first meeting sections (enriched in getTimeline). */
  lifecycle?: MeetingLifecycle | null;
};

/** Stable, reconstructible drawer id for a legacy (pre-fusion) briefs/meetings row. */
export function legacyEventKey(item: Pick<TimelineItem, "id">): string {
  return `m:${item.id}`;
}

/**
 * Stable, reconstructible drawer id for a fused timeline row (D9). Fused rows carry
 * no plain `id` — key off whichever activity ids/gap event id it has, falling back to
 * title+time for a gap row with none of those yet.
 */
export function fusedEventKey(
  item: Pick<
    FusedItem,
    "brief" | "meeting" | "gap_event_id" | "title" | "occurred_at"
  >,
): string {
  const b = item.brief?.activity_id || "";
  const m = item.meeting?.activity_id || "";
  const g = item.gap_event_id || "";
  if (b || m || g) return `f:${b}:${m}:${g}`;
  return `f:t:${encodeURIComponent(item.title || "")}:${item.occurred_at || ""}`;
}

/**
 * Lean per-event projection for the Calendar grid views (Month/Day/Multi-day/List) —
 * T####### ("views are querying too much"). Deliberately excludes `work` / `lifecycle` /
 * `related` — those cost an extra batch of task/comment/approval/decision queries per
 * item (`attachTimelineWork` / `attachMeetingLifecycles` in `getTimeline` below) that a
 * grid cell or lean row never renders. Full detail loads lazily, and only for the one
 * event opened, via `CalendarEventBody` (`components/timeline/CalendarEventDrawer.tsx`),
 * which still calls the full `getTimeline`.
 */
export type CalendarGridEvent = {
  key: string;
  occurred_at: string | null;
  title: string;
  domain: string | null;
  /** null in legacy (pre-fusion) mode — there is no fusion state to report. */
  fusion_status: FusedItem["fusion_status"] | null;
  type: string | null;
};

/**
 * `getCalendarGrid` — reads the same `cockpit_data` RPC `getTimeline` does (the RPC
 * itself computes the whole Cockpit surface in one call regardless of caller), but
 * skips the client-side per-item enrichment passes so a Calendar render does not pay
 * for task/comment/approval/lifecycle data it never shows. See `CalendarGridEvent`.
 *
 * `bounds` (T####### — month-scoped query): forwarded to `cockpit_data`'s `p_from`/
 * `p_to`, which bound the RPC's fused-timeline arms to the caller's visible window
 * server-side (see `(earlier migration)`) — arms A/B
 * previously pulled EVERY brief and EVERY call-only meeting note ever written on every
 * call, which is what made Calendar's first paint slow. Omitted → unbounded, same as
 * before this change (used only by the drawer's ad-hoc lookups, never the grid load).
 */
export async function getCalendarGrid(
  sb: Sb,
  bounds?: { from?: string | null; to?: string | null },
): Promise<CalendarGridEvent[]> {
  const data = await getCockpitData(sb, bounds);
  const timelineRaw = data.timeline as
    | { fused?: FusedItem[] | null; briefs?: TimelineItem[]; meetings?: TimelineItem[] }
    | undefined;
  const hasFused =
    !!timelineRaw && Object.prototype.hasOwnProperty.call(timelineRaw, "fused");

  if (hasFused) {
    const fused = timelineRaw?.fused || [];
    return fused.map((item) => ({
      key: fusedEventKey(item),
      occurred_at: item.occurred_at,
      title: item.title || "Untitled",
      domain: item.domain,
      fusion_status: item.fusion_status,
      type: `fused:${item.fusion_status}`,
    }));
  }

  const briefs = (timelineRaw?.briefs as TimelineItem[]) || [];
  const meetings = (timelineRaw?.meetings as TimelineItem[]) || [];
  return [...briefs, ...meetings].map((item) => ({
    key: legacyEventKey(item),
    occurred_at: item.occurred_at ?? null,
    title: timelineTitle(item),
    domain: item.domain ?? null,
    fusion_status: null,
    type: item.type ?? null,
  }));
}

export type NotificationItem = {
  id: string;
  kind?: string | null;
  title?: string | null;
  body?: string | null;
  source_path?: string | null;
  status?: string | null;
  href?: string | null;
  severity?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at?: string | null;
};

export type KbHealth = {
  approvals_pending?: number;
  notifications_unread?: number;
  extraction_gaps?: {
    count?: number;
    items?: Array<{
      date?: string;
      occurred_at?: string;
      title?: string;
      wiki_source_path?: string;
    }>;
  };
  entity_counts?: Record<string, number>;
  decisions?: {
    total?: number;
    pending_apply?: number;
    last_5?: Array<{
      type?: string;
      verdict?: string;
      title?: string;
      decided_at?: string;
    }>;
  };
  hygiene?: {
    needs_review_contacts?: number;
    accounts_never_researched?: number;
    territories_mapped?: number;
    entity_counts?: Record<string, number>;
  };
  note?: string | null;
};

/**
 * Lane 1 of the Meeting Pipeline Health surface — the hourly `meeting-ingest`
 * job (renamed from `extract-ready-meetings`, enrich→extract in one run). See
 * `(internal design doc)` §4 and
 * the RPC `public.cockpit_meeting_pipeline_health()`
 * (`supabase/migrations/(earlier migration)`).
 * Every field is nullable — a fresh environment with no job run yet returns an
 * all-null lane, which the panel renders as "no data yet", not zero/healthy.
 */
export type MeetingIngestLane = {
  pending?: number | null;
  ready_backlog?: number | null;
  enriched_last_run?: number | null;
  extracted_last_run?: number | null;
  flagged_needs_review?: number | null;
  last_run_at?: string | null;
  last_run_status?: string | null;
  verdict?: string | null;
  pr_url?: string | null;
  ci_status?: string | null;
};

/**
 * Lane 2 — the EOD `meeting-cleanup` job's sync reconciler + a live count of
 * `meeting_note`/`wiki` activities. `sync_drift`/`reconciler_healed` stay null
 * until the Phase-3 reconciler (`(internal agent config)` § Sync
 * Reconciler) starts writing them — never fabricate a number client-side.
 * `guardrail_refusals_today` is read opportunistically (see the migration
 * header) and is expected to be null until a future job emits it.
 */
export type MeetingSyncLane = {
  sync_drift?: number | null;
  sync_drift_before?: number | null;
  reconciler_healed?: number | null;
  guardrail_refusals_today?: number | null;
  last_sync_at?: string | null;
  last_sync_status?: string | null;
  verdict?: string | null;
  db_meeting_activities?: number | null;
};

export type MeetingPipelineHealth = {
  meeting_ingest: MeetingIngestLane;
  sync: MeetingSyncLane;
};

/**
 * Deliverables success contract (S1–S6) — Phase 4 of
 * (internal design doc)
 *
 * Read via the STABLE `cockpit_deliverables_health` RPC, which deliberately
 * does NOT reap and does NOT escalate (its mutating twin
 * `escalate_deliverables_health` runs once a day on the deliverables-health
 * job). So `s5_stale_reserved_files` here is the count PENDING the next reap,
 * not an unaddressed fault.
 */
export type DeliverablesS6Gauge = {
  object_count?: number | null;
  total_bytes?: number | null;
  objects_30d?: number | null;
  bytes_30d?: number | null;
  top_families?: { family_slug: string; objects: number; bytes: number }[] | null;
};

export type DeliverablesHealth = {
  checked_at?: string | null;
  /** S1 — ready files with no file_links row. Escalates only via the 48h count. */
  s1_orphan_ready_files?: number | null;
  s1_orphan_ready_files_48h?: number | null;
  /** S2/S3 — data-loss-adjacent; tier-1 the moment either is non-zero. */
  s2_dangling_storage_paths?: number | null;
  s3_unregistered_objects?: number | null;
  /** S4 — reported, never auto-repaired, never escalated. */
  s4_share_account_divergence?: number | null;
  /** S5 — self-healing; this is what is waiting on the next daily reap. */
  s5_stale_reserved_files?: number | null;
  /** S6 — gauge, never a pass/fail. */
  s6?: DeliverablesS6Gauge | null;
  /** Blind-spot counter, not part of S1–S6. */
  unstated_files?: number | null;
};

export type QueueJobRow = {
  ref?: string;
  kind?: string;
  status?: string | null;
  /** Display/reference only — e.g. "W#######". NEVER a foreign key. */
  short_id?: string | null;
  claimed_by?: string | null;
  last_heartbeat_at?: string | null;
  error?: string | null;
  updated_at?: string | null;
  name?: string;
  command?: string | null;
  schedule_cron?: string | null;
  last_status?: string | null;
  last_updated_at?: string | null;
  primary_runtime_id?: string | null;
  runtime_name?: string | null;
  runtime_type?: string | null;
  runtime_enabled?: boolean | null;
  unbound?: boolean;
};

export type HeartbeatTick = {
  id?: string;
  tick_at?: string | null;
  created_at?: string | null;
  kind?: string | null;
  orchestrator_runtime?: string | null;
  payload?: Record<string, unknown> | null;
};

export type QueueData = {
  in_progress_count?: number;
  in_progress?: QueueJobRow[];
  scheduled?: QueueJobRow[];
  recent?: QueueJobRow[];
  runtimes?: AgentRuntime[];
  unbound_count?: number;
  recent_ticks?: HeartbeatTick[];
};

const WIKI_GITHUB_BASE =
  process.env.NEXT_PUBLIC_WIKI_GITHUB_BASE ||
  "https://github.com/your-org/your-repo/blob/main/";

export function wikiUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  const clean = path.replace(/^\//, "");
  return `${WIKI_GITHUB_BASE}${clean}`;
}

export function timelineTitle(item: TimelineItem): string {
  const meta = item.metadata || {};
  return (
    item.summary ||
    (typeof meta.title === "string" ? meta.title : null) ||
    item.source_id ||
    "Untitled"
  );
}

export function timelineWikiPath(item: TimelineItem): string | null {
  const meta = item.metadata || {};
  const sync = meta.wiki_sync as { source_path?: string } | undefined;
  const path =
    (typeof meta.wiki_source_path === "string" && meta.wiki_source_path) ||
    (typeof meta.path === "string" && meta.path) ||
    sync?.source_path ||
    null;
  return path;
}

async function attachTimelineSummaries(
  sb: Sb,
  items: TimelineItem[],
): Promise<TimelineItem[]> {
  if (!items.length) return items;
  const ids = items.map((i) => i.id).filter(Boolean);
  const { data, error } = await sb
    .from("activities")
    .select("id,content")
    .in("id", ids);
  if (error) {
    console.error("attachTimelineSummaries", error.message);
    return items.map((item) => ({
      ...item,
      executive_summary:
        extractExecutiveSummary(item.content_preview) || null,
    }));
  }
  const byId = new Map<string, string>();
  for (const row of data || []) {
    const id = String((row as { id?: unknown }).id || "");
    const content =
      typeof (row as { content?: unknown }).content === "string"
        ? (row as { content: string }).content
        : "";
    if (id) byId.set(id, content);
  }
  return items.map((item) => {
    const full = byId.get(item.id) || item.content_preview || "";
    return {
      ...item,
      executive_summary: extractExecutiveSummary(full) || null,
    };
  });
}

const RELATED_ACTIVITY_LINK: Record<
  string,
  { table: string; fk: string }
> = {
  contact: { table: "activity_contact_links", fk: "contact_id" },
  account: { table: "activity_account_links", fk: "account_id" },
  deal: { table: "activity_deal_links", fk: "deal_id" },
  project: { table: "activity_project_links", fk: "project_id" },
  campaign: { table: "activity_campaign_links", fk: "campaign_id" },
};

async function loadTimelineRelatedActivities(
  sb: Sb,
  items: TimelineItem[],
): Promise<Map<string, RelatedWorkActivity[]>> {
  const out = new Map<string, RelatedWorkActivity[]>();
  if (!items.length) return out;

  // Collect CRM ids per timeline card.
  const perItem = items.map((item) => {
    const refs: Array<{ type: string; id: string }> = [];
    for (const r of item.related || []) {
      const typ = singularLinkType(String(r.type || ""));
      const id = typeof r.id === "string" ? r.id.trim() : "";
      if (!id || !RELATED_ACTIVITY_LINK[typ]) continue;
      refs.push({ type: typ, id });
    }
    return { itemId: item.id, refs };
  });

  const byType = new Map<string, Set<string>>();
  for (const row of perItem) {
    for (const r of row.refs) {
      if (!byType.has(r.type)) byType.set(r.type, new Set());
      byType.get(r.type)!.add(r.id);
    }
  }

  // entityId → activity ids
  const entityActs = new Map<string, string[]>();
  await Promise.all(
    [...byType.entries()].map(async ([typ, ids]) => {
      const cfg = RELATED_ACTIVITY_LINK[typ];
      if (!cfg || !ids.size) return;
      const { data, error } = await sb
        .from(cfg.table)
        .select("*")
        .in(cfg.fk, [...ids])
        .limit(80);
      if (error) {
        console.error("timeline.related_acts", typ, error.message);
        return;
      }
      for (const row of data || []) {
        const rec = row as unknown as Record<string, unknown>;
        const eid = String(rec[cfg.fk] || "");
        const aid = String(rec.activity_id || "");
        if (!eid || !aid) continue;
        const key = `${typ}:${eid}`;
        const list = entityActs.get(key) || [];
        list.push(aid);
        entityActs.set(key, list);
      }
    }),
  );

  const allActIds = [
    ...new Set([...entityActs.values()].flat()),
  ].filter(Boolean);
  if (!allActIds.length) return out;

  const { data: acts, error: actErr } = await sb
    .from("activities")
    .select("id,type,occurred_at,summary")
    .in("id", allActIds.slice(0, 200))
    .order("occurred_at", { ascending: false })
    .limit(120);
  if (actErr) {
    console.error("timeline.activities", actErr.message);
    return out;
  }

  const actById = new Map<string, RelatedWorkActivity>();
  for (const a of acts || []) {
    const id = String((a as { id?: unknown }).id || "");
    if (!id) continue;
    const typ = String((a as { type?: unknown }).type || "activity");
    // Prefer email/calendar signal on brief cards; keep meetings too.
    actById.set(id, {
      id,
      type: typ,
      summary:
        (typeof (a as { summary?: unknown }).summary === "string" &&
          (a as { summary: string }).summary) ||
        typ,
      occurred_at:
        typeof (a as { occurred_at?: unknown }).occurred_at === "string"
          ? (a as { occurred_at: string }).occurred_at
          : null,
    });
  }

  for (const row of perItem) {
    const seen = new Set<string>();
    const list: RelatedWorkActivity[] = [];
    for (const r of row.refs) {
      for (const aid of entityActs.get(`${r.type}:${r.id}`) || []) {
        if (aid === row.itemId || seen.has(aid)) continue;
        const act = actById.get(aid);
        if (!act) continue;
        seen.add(aid);
        list.push(act);
      }
    }
    list.sort((a, b) => {
      const ta = a.occurred_at ? Date.parse(a.occurred_at) : 0;
      const tb = b.occurred_at ? Date.parse(b.occurred_at) : 0;
      return tb - ta;
    });
    out.set(row.itemId, list.slice(0, 6));
  }
  return out;
}

async function attachTimelineWork(
  sb: Sb,
  items: TimelineItem[],
): Promise<TimelineItem[]> {
  if (!items.length) return items;
  const withSummaries = await attachTimelineSummaries(sb, items);
  const refs = withSummaries.map((item) => ({
    type: item.type || "wiki_meeting_brief",
    id: item.id,
    wikiPath: timelineWikiPath(item),
  }));
  const [map, activitiesByItem] = await Promise.all([
    loadRelatedWork(sb, refs),
    loadTimelineRelatedActivities(sb, withSummaries),
  ]);
  return withSummaries.map((item) => {
    const key = relatedWorkKey(
      singularLinkType(item.type || "wiki_meeting_brief"),
      item.id,
    );
    const base = map.get(key);
    const activities = activitiesByItem.get(item.id) || [];
    if (!base && !activities.length) return item;
    return {
      ...item,
      work: {
        tasks: base?.tasks || [],
        comments: base?.comments || [],
        approvals: base?.approvals || [],
        activities,
      },
    };
  });
}

export async function getTimeline(sb: Sb): Promise<{
  briefs: TimelineItem[];
  meetings: TimelineItem[];
  /**
   * D9 fused strip. `null` when the RPC predates `timeline.fused` (the key is
   * absent) — the caller must fall back to the legacy briefs/meetings view in
   * that case. An empty array means the new RPC ran but found nothing fused,
   * which is a real (renderable) empty state, not a fallback signal.
   */
  fused: FusedItem[] | null;
}> {
  const data = await getCockpitData(sb);
  const briefs = (data.timeline?.briefs as TimelineItem[]) || [];
  const meetings = (data.timeline?.meetings as TimelineItem[]) || [];
  const timelineRaw = data.timeline as { fused?: unknown } | undefined;
  const fused =
    timelineRaw && Object.prototype.hasOwnProperty.call(timelineRaw, "fused")
      ? ((timelineRaw.fused as FusedItem[] | null) ?? [])
      : null;
  const [briefsEnriched, meetingsEnriched] = await Promise.all([
    attachTimelineWork(sb, briefs),
    attachTimelineWork(sb, meetings),
  ]);
  try {
    const { byItemId, fusedLives } = await attachMeetingLifecycles(
      sb,
      [...briefsEnriched, ...meetingsEnriched],
      fused,
    );
    const stamp = (row: TimelineItem): TimelineItem => ({
      ...row,
      lifecycle: byItemId.get(String(row.id)) || row.lifecycle || null,
    });
    return {
      briefs: briefsEnriched.map(stamp),
      meetings: meetingsEnriched.map(stamp),
      fused: fused
        ? fused.map((row, i) => ({ ...row, lifecycle: fusedLives[i] || null }))
        : null,
    };
  } catch (e) {
    console.error("getTimeline.lifecycle", e);
    return { briefs: briefsEnriched, meetings: meetingsEnriched, fused };
  }
}

export async function getNotifications(sb: Sb): Promise<{
  unread: number;
  items: NotificationItem[];
}> {
  const data = await getCockpitData(sb);
  const items = (data.notifications?.items as NotificationItem[]) || [];
  return {
    unread: Number(data.notifications?.unread ?? items.length),
    items,
  };
}

export async function resolveNotification(
  sb: Sb,
  id: string,
  status: "read" | "dismissed",
): Promise<void> {
  const { data, error } = await sb.rpc("cockpit_notification_set_status", {
    p_id: id,
    p_status: status,
  });
  if (error) throw new Error(errMsg(error, "notification resolve failed"));
  const row = data as { ok?: boolean; error?: string } | null;
  if (row && row.ok === false) {
    throw new Error(row.error || "notification resolve failed");
  }
}

export async function getKbHealth(sb: Sb): Promise<KbHealth> {
  const data = await getCockpitData(sb);
  return (data.kb_health as KbHealth) || {};
}

const EMPTY_MEETING_PIPELINE_HEALTH: MeetingPipelineHealth = {
  meeting_ingest: {},
  sync: {},
};

/**
 * Meeting Pipeline Health (Phase 4, meeting-pipeline swim-lanes) — calls the
 * dedicated RPC directly (not folded into `cockpit_data`), same call shape as
 * `getKbHealth`/`getEnrichedQueue`: fetch, normalize, return typed lanes.
 */
export async function getMeetingPipelineHealth(
  sb: Sb,
): Promise<MeetingPipelineHealth> {
  const { data, error } = await sb.rpc("cockpit_meeting_pipeline_health", {});
  if (error) {
    console.error("getMeetingPipelineHealth", error.message);
    return EMPTY_MEETING_PIPELINE_HEALTH;
  }
  const row = (data as MeetingPipelineHealth | null) || null;
  if (!row) return EMPTY_MEETING_PIPELINE_HEALTH;
  return {
    meeting_ingest: row.meeting_ingest || {},
    sync: row.sync || {},
  };
}

const EMPTY_DELIVERABLES_HEALTH: DeliverablesHealth = {};

/**
 * Deliverables health (Files Phase 4) — same call shape as
 * `getMeetingPipelineHealth`: its own RPC, not folded into `cockpit_data`.
 *
 * The RPC is STABLE by design: rendering the tile must never run the S5 reaper
 * or mint an escalation. Both of those belong to the daily job.
 */
export async function getDeliverablesHealth(sb: Sb): Promise<DeliverablesHealth> {
  const { data, error } = await sb.rpc("cockpit_deliverables_health", {});
  if (error) {
    console.error("getDeliverablesHealth", error.message);
    return EMPTY_DELIVERABLES_HEALTH;
  }
  return (data as DeliverablesHealth | null) || EMPTY_DELIVERABLES_HEALTH;
}

/**
 * One Rank-1 (`activity.quality`) shadow decision row — T#######, the
 * read-only Decisions surface. Sourced from `decisions.runs`/`answers`/
 * `gates` joined to the owning activity, any linked `approvals` row, and any
 * shadow-disagreement `cockpit_notifications` row
 * (`supabase/migrations/(earlier migration)`).
 * `work_item_id` / `decision_record_present` is reserved for a future
 * fleet-lane flow — expect it null/false for today's data-plane Rank-1 runs;
 * that is the honest "missing", not a bug.
 */
export type DecisionRank1Row = {
  run_id: string;
  created_at: string;
  shadow: boolean;
  error: string | null;
  work_item_id: string | null;
  activity_id: string;
  activity_summary: string | null;
  activity_type: string | null;
  live_quality_class: string | null;
  answer_id: string | null;
  quality_class: string | null;
  confidence: number | null;
  gate_verdict: "auto" | "hold" | "escalate" | "blocked_by_rule" | null;
  gate_threshold: number | null;
  gate_rule_reason: string | null;
  gate_acted: boolean | null;
  approval_id: string | null;
  approval_status: string | null;
  shadow_disagreement: boolean;
  notification_status: string | null;
};

/** Read-only Rank-1 decision list. Never mutates — see the RPC's own header. */
export async function getDecisionsRank1(
  sb: Sb,
  limit = 200,
): Promise<DecisionRank1Row[]> {
  const { data, error } = await sb.rpc("cockpit_decisions_rank1_list", {
    p_limit: limit,
  });
  if (error) {
    console.error("getDecisionsRank1", error.message);
    return [];
  }
  const row = data as { rows?: DecisionRank1Row[] } | null;
  return Array.isArray(row?.rows) ? (row!.rows as DecisionRank1Row[]) : [];
}

/**
 * One classifier ("flow") usage-stats row — T#######, the Cockpit "Classifiers"
 * surface. Sourced from `decisions.flows` aggregated against `decisions.runs`/
 * `answers`/`gates`/`outcomes`
 * (`supabase/migrations/(earlier migration)`). Zero
 * runs for a flow means every count is 0 and every rate is null — that is the
 * honest empty state (T#######, the worker producing runs, is a separate,
 * still-pending dependency), never a fabricated number.
 */
export type ClassifierGateMix = Partial<
  Record<"auto" | "hold" | "escalate" | "blocked_by_rule", number>
>;

export type ClassifierConfidenceBucket = { bucket: number; count: number };

export type ClassifierStatsRow = {
  flow_key: string;
  description: string;
  enabled: boolean;
  act_policy: Record<string, unknown> | null;
  runs_24h: number;
  runs_7d: number;
  runs_all: number;
  last_run_at: string | null;
  error_count: number;
  error_rate: number | null;
  cost_usd_total: number | null;
  input_tokens_total: number | null;
  output_tokens_total: number | null;
  gate_mix: ClassifierGateMix;
  confidence_histogram: ClassifierConfidenceBucket[];
  shadow_disagreement_rate: number | null;
  outcomes_n: number;
};

/** Read-only per-classifier usage stats. Never mutates — see the RPC's own header. */
export async function getClassifierStats(sb: Sb): Promise<ClassifierStatsRow[]> {
  const { data, error } = await sb.rpc("cockpit_classifiers_stats", {});
  if (error) {
    console.error("getClassifierStats", error.message);
    return [];
  }
  const row = data as { flows?: ClassifierStatsRow[] } | null;
  return Array.isArray(row?.flows) ? (row!.flows as ClassifierStatsRow[]) : [];
}

export async function getEnrichedQueue(sb: Sb): Promise<QueueData> {
  const data = await getCockpitData(sb);
  const queue = { ...((data.queue as QueueData) || {}) };

  try {
    const runtimes = await listAgentRuntimes(sb, { includeDisabled: true });
    const runtimeById = new Map(runtimes.map((r) => [r.id, r]));

    const { data: bindRaw, error: bindErr } = await sb.rpc("ops_job_runtime_binds", {});
    if (bindErr) throw bindErr;
    const binds = asArray(bindRaw);
    const bindByName = new Map<
      string,
      {
        primary_runtime_id: string | null;
        runtime_name: string | null;
        runtime_type: string | null;
        runtime_enabled: boolean | null;
      }
    >();
    for (const j of binds) {
      if (!j || typeof j !== "object") continue;
      const row = j as Record<string, unknown>;
      const name = String(row.name ?? "");
      if (!name) continue;
      bindByName.set(name, {
        primary_runtime_id: row.primary_runtime_id
          ? String(row.primary_runtime_id)
          : null,
        runtime_name: (row.runtime_name as string) ?? null,
        runtime_type: (row.runtime_type as string) ?? null,
        runtime_enabled:
          row.runtime_enabled == null ? null : Boolean(row.runtime_enabled),
      });
    }

    const scheduled = Array.isArray(queue.scheduled) ? queue.scheduled : [];
    queue.scheduled = scheduled.map((row) => {
      const name = String(row.name ?? "");
      const bind = bindByName.get(name);
      const rid = bind?.primary_runtime_id ?? null;
      const rt = rid ? runtimeById.get(rid) : undefined;
      const runtimeEnabled =
        bind?.runtime_enabled ?? (rt ? Boolean(rt.enabled) : null);
      const unbound = !rid || runtimeEnabled === false;
      return {
        ...row,
        primary_runtime_id: rid,
        runtime_name: bind?.runtime_name ?? rt?.name ?? null,
        runtime_type: bind?.runtime_type ?? rt?.runtime ?? null,
        runtime_enabled: runtimeEnabled,
        unbound,
      };
    });
    queue.runtimes = runtimes.filter((r) => r.enabled !== false);
    queue.unbound_count = queue.scheduled.filter((s) => s.unbound).length;

    const { data: ticksRaw, error: ticksErr } = await sb.rpc(
      "ops_heartbeat_runs_recent",
      { p_limit: 10 },
    );
    if (ticksErr) throw ticksErr;
    queue.recent_ticks = asArray(ticksRaw) as HeartbeatTick[];
  } catch {
    /* enrichment best-effort — bare queue still useful */
  }

  return queue;
}

export type OpsLogsData = {
  ticks: HeartbeatTick[];
  runs: QueueJobRow[];
};

/** Heartbeat ticks + recent work-item runs for /logs. */
export async function getOpsLogs(
  sb: Sb,
  opts?: { tickLimit?: number; runLimit?: number },
): Promise<OpsLogsData> {
  const tickLimit = Math.max(1, Math.min(opts?.tickLimit ?? 50, 50));
  const runLimit = Math.max(1, Math.min(opts?.runLimit ?? 100, 200));

  const [ticksRes, runsRes] = await Promise.all([
    sb.rpc("ops_heartbeat_runs_recent", { p_limit: tickLimit }),
    sb.rpc("work_items_list", { p_limit: runLimit, p_status: null }),
  ]);
  if (ticksRes.error) throw new Error(errMsg(ticksRes.error, "ops_heartbeat_runs_recent failed"));
  if (runsRes.error) throw new Error(errMsg(runsRes.error, "work_items_list failed"));

  return {
    ticks: asArray(ticksRes.data) as HeartbeatTick[],
    runs: asArray(runsRes.data) as QueueJobRow[],
  };
}

export async function setJobRuntime(
  sb: Sb,
  jobName: string,
  runtimeId: string | null,
): Promise<void> {
  const { error } = await sb.rpc("ops_routine_set_runtime", {
    p_routine_name: jobName,
    p_runtime_id: runtimeId,
  });
  if (error) throw new Error(errMsg(error, "ops_routine_set_runtime failed"));
}

export async function heartbeatBootstrap(sb: Sb): Promise<unknown> {
  const { data, error } = await sb.rpc("ops_heartbeat_bootstrap");
  if (error) throw new Error(errMsg(error, "ops_heartbeat_bootstrap failed"));
  return data ?? { ok: true };
}

/** Forward user JWT to ops-heartbeat run_now (Edge). */
export async function heartbeatRunNow(accessToken: string): Promise<unknown> {
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
  if (!base) throw new Error("NEXT_PUBLIC_SUPABASE_URL missing");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const res = await fetch(`${base}/functions/v1/ops-heartbeat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
        apikey: anon,
      },
      body: JSON.stringify({ action: "run_now" }),
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { raw: text.slice(0, 500) };
    }
    if (!res.ok) {
      throw new Error(
        `ops-heartbeat ${res.status}: ${
          typeof parsed === "object" && parsed && "error" in parsed
            ? String((parsed as { error: unknown }).error)
            : text.slice(0, 200)
        }`,
      );
    }
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

export function fmtNextRunPt(cron: string | null | undefined): string {
  if (!cron) return "—";
  // Display cron as-is; Edge had PT next-run calc — keep light here.
  return cron;
}

/** Format a UTC hour as a local PT time label (DST-safe via Intl). */
function utcHourToPt(hourUtc: number, minute: number): string {
  const d = new Date();
  d.setUTCHours(hourUtc, minute, 0, 0);
  return d.toLocaleTimeString("en-US", {
    timeZone: "America/Los_Angeles",
    hour: "numeric",
    minute: minute === 0 ? undefined : "2-digit",
  });
}

const DOW_LABELS: Record<string, string> = {
  "*": "daily",
  "1-5": "weekdays",
  "0,6": "weekends",
  "6,0": "weekends",
  "0": "Sun",
  "1": "Mon",
  "2": "Tue",
  "3": "Wed",
  "4": "Thu",
  "5": "Fri",
  "6": "Sat",
};

/**
 * Human label for the common cron shapes in ops.job_definitions, PT-normalized.
 * Falls back to the raw cron when the shape isn't recognized. Effective firing is
 * additionally gated by the Edge heartbeat's PT tick grid.
 */
/** `zone`: a self-hosted install reads its crons in this time zone, so nothing is converted. */
export function describeCronPt(cron: string | null | undefined, zone?: string | null): string {
  if (!cron) return "—";
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return cron;
  const [min, hour, dom, , dow] = parts;
  if (dom !== "*") return cron;
  const dowLabel = DOW_LABELS[dow];
  const m = /^\d+$/.test(min) ? parseInt(min, 10) : NaN;
  if (Number.isNaN(m)) return cron;
  if (hour === "*") {
    return dow === "*" ? "hourly (on tick)" : `hourly, ${dowLabel || dow} (on tick)`;
  }
  const stepMatch = hour.match(/^\*\/(\d+)$/);
  if (stepMatch) {
    const base = `every ${stepMatch[1]}h`;
    return dow === "*" ? base : `${base}, ${dowLabel || dow}`;
  }
  if (/^\d+$/.test(hour)) {
    if (zone) return `${dowLabel || dow} ${hour.padStart(2, "0")}:${String(m).padStart(2, "0")} ${zone}`;
    const at = utcHourToPt(parseInt(hour, 10), m);
    return `${dowLabel || dow} ${at} PT`;
  }
  return cron;
}

/** Tables supported by Edge entity_get / Next entity drawer. */
export const ENTITY_TABLES = [
  "contacts",
  "accounts",
  "deals",
  "projects",
  "campaigns",
  "territories",
  "campaign_members",
  "sdr_prospects",
  "marketing_content_items",
  "icp_profiles",
] as const;

export type EntityTable = (typeof ENTITY_TABLES)[number];

const ENTITY_CFG: Record<
  string,
  { table: EntityTable; select: string; nameCol: string }
> = {
  contact: {
    table: "contacts",
    select:
      "id,slug,full_name,first_name,last_name,email,title,location,linkedin_url,account_id,summary,lifecycle_stage,relationship,relationship_note,relationship_set_by,relationship_set_at,newsletter_opt_out,newsletter_opt_out_at,newsletter_opt_out_source,updated_at,created_at,extraction_metadata,canonical_contact_id,canonical_link_kind",
    nameCol: "full_name",
  },
  contacts: {
    table: "contacts",
    select:
      "id,slug,full_name,first_name,last_name,email,title,location,linkedin_url,account_id,summary,lifecycle_stage,relationship,relationship_note,relationship_set_by,relationship_set_at,newsletter_opt_out,newsletter_opt_out_at,newsletter_opt_out_source,updated_at,created_at,extraction_metadata,canonical_contact_id,canonical_link_kind",
    nameCol: "full_name",
  },
  account: {
    table: "accounts",
    select:
      "id,slug,name,domain,website,industry,headquarters_city,headquarters_country,lifecycle_stage,relationship,relationship_note,relationship_set_by,relationship_set_at,summary,updated_at,created_at,extraction_metadata,employee_band,revenue_band,icp_id,icp_tier,fit_score,fit_reasons,icp_version_scored,fit_scored_at",
    nameCol: "name",
  },
  accounts: {
    table: "accounts",
    select:
      "id,slug,name,domain,website,industry,headquarters_city,headquarters_country,lifecycle_stage,relationship,relationship_note,relationship_set_by,relationship_set_at,summary,updated_at,created_at,extraction_metadata,employee_band,revenue_band,icp_id,icp_tier,fit_score,fit_reasons,icp_version_scored,fit_scored_at",
    nameCol: "name",
  },
  deal: {
    table: "deals",
    select:
      "id,slug,name,stage,status,amount_cents,value,account_id,campaign_id,end_customer_account_id,bill_to_account_id,referring_partner_account_id,close_date,lead_source,scorecard,deal_summary,deal_details,product_offering,strategic_questions,next_steps,updated_at,created_at,agent_state",
    nameCol: "name",
  },
  deals: {
    table: "deals",
    select:
      "id,slug,name,stage,status,amount_cents,value,account_id,campaign_id,end_customer_account_id,bill_to_account_id,referring_partner_account_id,close_date,lead_source,scorecard,deal_summary,deal_details,product_offering,strategic_questions,next_steps,updated_at,created_at,agent_state",
    nameCol: "name",
  },
  project: {
    table: "projects",
    select:
      "id,name,status,classification,start_date,end_date,account_id,deal_id,campaign_id,client_account_id,end_customer_account_id,bill_to_account_id,repo_url,updated_at,created_at,agent_state",
    nameCol: "name",
  },
  projects: {
    table: "projects",
    select:
      "id,name,status,classification,start_date,end_date,account_id,deal_id,campaign_id,client_account_id,end_customer_account_id,bill_to_account_id,repo_url,updated_at,created_at,agent_state",
    nameCol: "name",
  },
  campaign: {
    table: "campaigns",
    select:
      "id,slug,name,description,status,campaign_type,goal,start_date,end_date,exclude_deals_from_board,updated_at,created_at,metadata",
    nameCol: "name",
  },
  campaigns: {
    table: "campaigns",
    select:
      "id,slug,name,description,status,campaign_type,goal,start_date,end_date,exclude_deals_from_board,updated_at,created_at,metadata",
    nameCol: "name",
  },
  territory: {
    table: "territories",
    select:
      "id,slug,name,partner_account_id,parent_id,dimensions,partner_fy,status,aliases,properties,updated_at,created_at",
    nameCol: "name",
  },
  territories: {
    table: "territories",
    select:
      "id,slug,name,partner_account_id,parent_id,dimensions,partner_fy,status,aliases,properties,updated_at,created_at",
    nameCol: "name",
  },
  campaign_member: {
    table: "campaign_members",
    select:
      "id,campaign_id,contact_id,account_id,member_status,added_at,status_changed_at,metadata",
    nameCol: "id",
  },
  campaign_members: {
    table: "campaign_members",
    select:
      "id,campaign_id,contact_id,account_id,member_status,added_at,status_changed_at,metadata",
    nameCol: "id",
  },
  sdr_prospect: {
    table: "sdr_prospects",
    select:
      "id,campaign_id,account_id,contact_id,source,source_url,company_name_raw,role_title,status,dq_reason,posted_at,metadata,created_at,updated_at",
    nameCol: "company_name_raw",
  },
  sdr_prospects: {
    table: "sdr_prospects",
    select:
      "id,campaign_id,account_id,contact_id,source,source_url,company_name_raw,role_title,status,dq_reason,posted_at,metadata,created_at,updated_at",
    nameCol: "company_name_raw",
  },
  // Marketing sidebar (Task 7b, T#######) — read-only v1, no relational FKs to
  // resolve (content↔ICP is free-text, not an FK — design plan §3.1/§4.2), so
  // these need no special-case block in getEntity() below; the generic field
  // list + nameCol is the whole drawer.
  marketing_content_item: {
    table: "marketing_content_items",
    select:
      "id,title,slug,content_type,status,icp,ai_tool,blog_type,content_body,scheduled_for,published_at,publish_date,published_url,external_post_id,external_post_url,publish_error,publish_attempts,connection_id,post_kind,parent_item_id,media_refs,engagement_stats,weekly_run_id,created_at,updated_at",
    nameCol: "title",
  },
  marketing_content_items: {
    table: "marketing_content_items",
    select:
      "id,title,slug,content_type,status,icp,ai_tool,blog_type,content_body,scheduled_for,published_at,publish_date,published_url,external_post_id,external_post_url,publish_error,publish_attempts,connection_id,post_kind,parent_item_id,media_refs,engagement_stats,weekly_run_id,created_at,updated_at",
    nameCol: "title",
  },
  icp_profile: {
    table: "icp_profiles",
    select:
      "id,name,slug,version,status,is_default,criteria,profile_owner,review_due,effective_from,activated_at,supersedes_id,owner_user_id,created_at,updated_at",
    nameCol: "name",
  },
  icp_profiles: {
    table: "icp_profiles",
    select:
      "id,name,slug,version,status,is_default,criteria,profile_owner,review_due,effective_from,activated_at,supersedes_id,owner_user_id,created_at,updated_at",
    nameCol: "name",
  },
};

export function normalizeEntityTable(raw: string): EntityTable | null {
  const cfg = ENTITY_CFG[String(raw || "").toLowerCase()];
  return cfg?.table ?? null;
}

export type EntityChip = { type: string; id: string; name: string };

export type EntityActivityRow = {
  id: string;
  type: string | null;
  occurred_at: string | null;
  summary: string | null;
  wiki_path: string | null;
};

export type EntityRecord = {
  record_table: EntityTable;
  record_id: string;
  name: string | null;
  wiki_path: string | null;
  record: Record<string, unknown>;
  related: EntityChip[];
  activity: EntityActivityRow[];
  /** Open tasks / pending approvals / open comments for this record. */
  work?: RelatedWork | null;
  /** Contacts only — the identity family behind the drawer's Identities panel. */
  canonical?: ContactCanonical | null;
};

/** One row of a contact's identity family (contact-canonical-rollup §4.1). */
export type ContactIdentity = {
  contact_id: string;
  is_master: boolean;
  /** null on the master; 'merged' | 'alias_identity' on a sub. */
  link_kind: string | null;
  email: string | null;
  full_name: string | null;
};

/**
 * The `canonical` object the contact drawer renders as its Identities panel
 * (contact-canonical-rollup §4.1 / §4.4). Present on every contact, including
 * one with no subs — then `identities` is just the master itself.
 */
export type ContactCanonical = {
  /** true when the requested contact IS the master of its family. */
  is_master: boolean;
  master_id: string;
  master_name: string | null;
  /** Master first, then subs in created_at order (the SQL function's ORDER BY). */
  identities: ContactIdentity[];
};

/**
 * Sub kinds that represent a LIVE, addressable identity.
 *
 * `contact_identity_family` defaults to BOTH kinds (spec D3) because a rolled-up
 * *view* should include merged tombstones — a historical merge may have left
 * children behind. But anything that would SEND to an address (a reply-to
 * picker) must pass this narrower list instead: a merged tombstone is a dead
 * record, not a mailbox. Phase 4 is read-only and surfaces no such picker; this
 * constant exists so the rule is discoverable at the point a picker is added.
 */
export const LIVE_IDENTITY_KINDS = ["alias_identity"] as const;

/**
 * Resolve a contact's identity family via the Phase-1 SQL resolver.
 *
 * Called with a SUB's id this still returns the MASTER's family (that is the
 * resolver's contract), which is what lets a sub's drawer render a back-pointer
 * to its master. Not SECURITY DEFINER, so RLS applies under the caller's JWT —
 * a family member the user cannot see is simply absent.
 *
 * Best-effort: a contact predating the canonical columns, or an RPC failure,
 * yields null and the drawer just omits the panel rather than failing the load.
 */
async function contactCanonical(
  sb: Sb,
  contactId: string,
): Promise<ContactCanonical | null> {
  try {
    const { data, error } = await sb.rpc("contact_identity_family", {
      p_contact_id: contactId,
    });
    if (error) throw new Error(errMsg(error, "contact_identity_family failed"));
    const rows = Array.isArray(data) ? (data as Array<Record<string, unknown>>) : [];
    if (rows.length === 0) return null;

    const identities: ContactIdentity[] = rows.map((r) => ({
      contact_id: String(r.contact_id),
      is_master: r.is_master === true,
      link_kind: r.link_kind != null ? String(r.link_kind) : null,
      email: r.email != null ? String(r.email) : null,
      full_name: r.full_name != null ? String(r.full_name) : null,
    }));

    // The resolver orders master-first, but do not depend on ordering for
    // correctness — find it explicitly.
    const master = identities.find((i) => i.is_master) ?? identities[0];
    return {
      is_master: master.contact_id === contactId,
      master_id: master.contact_id,
      master_name: master.full_name,
      identities,
    };
  } catch (e) {
    console.error("getEntity.contactCanonical", e instanceof Error ? e.message : e);
    return null;
  }
}

const ACTIVITY_LINKS: Partial<Record<EntityTable, { table: string; fk: string }>> = {
  contacts: { table: "activity_contact_links", fk: "contact_id" },
  accounts: { table: "activity_account_links", fk: "account_id" },
  deals: { table: "activity_deal_links", fk: "deal_id" },
  projects: { table: "activity_project_links", fk: "project_id" },
  campaigns: { table: "activity_campaign_links", fk: "campaign_id" },
};

async function recentActivity(
  sb: Sb,
  table: EntityTable,
  id: string,
): Promise<EntityActivityRow[]> {
  const link = ACTIVITY_LINKS[table];
  if (!link) return [];
  const { data: links, error: linkErr } = await sb
    .from(link.table)
    .select("activity_id,created_at")
    .eq(link.fk, id)
    .order("created_at", { ascending: false })
    .limit(12);
  if (linkErr || !links?.length) return [];
  const ids = [...new Set(links.map((l) => String(l.activity_id)))];
  const { data: acts, error: actErr } = await sb
    .from("activities")
    .select("id,type,occurred_at,summary,metadata")
    .in("id", ids)
    .order("occurred_at", { ascending: false })
    .limit(8);
  if (actErr) return [];
  return (acts || []).map((a) => {
    const md = (a.metadata || {}) as Record<string, unknown>;
    const sync = md.wiki_sync as { source_path?: string } | undefined;
    const wiki =
      (typeof md.wiki_source_path === "string" && md.wiki_source_path) ||
      (typeof md.path === "string" && md.path) ||
      sync?.source_path ||
      null;
    return {
      id: String(a.id),
      type: (a.type as string) ?? null,
      occurred_at: (a.occurred_at as string) ?? null,
      summary: (a.summary as string) ?? null,
      wiki_path: wiki,
    };
  });
}

function wikiPathFromMetaRow(row: Record<string, unknown>): string | null {
  const em = row.extraction_metadata as Record<string, unknown> | undefined;
  const as = row.agent_state as Record<string, unknown> | undefined;
  const md = row.metadata as Record<string, unknown> | undefined;
  const wikiSync =
    (em?.wiki_sync as Record<string, unknown> | undefined) ||
    (as?.wiki_sync as Record<string, unknown> | undefined) ||
    (md?.wiki_sync as Record<string, unknown> | undefined);
  return wikiSync && typeof wikiSync.source_path === "string"
    ? wikiSync.source_path
    : null;
}

function slugFromWikiPath(wikiPath: string | null): string | null {
  if (!wikiPath) return null;
  const base = wikiPath.split("/").pop() ?? wikiPath;
  const slug = base.replace(/\.md$/i, "").trim().toLowerCase();
  return slug || null;
}

/** Resolve a FK uuid → wiki/db slug (+ display name). */
async function fkWikiMeta(
  sb: Sb,
  table:
    | "accounts"
    | "deals"
    | "campaigns"
    | "projects"
    | "contacts"
    | "territories",
  id: unknown,
): Promise<{ slug: string | null; name: string | null }> {
  if (typeof id !== "string" || !id.trim()) return { slug: null, name: null };
  // Per-table select — do NOT select columns that don't exist (accounts has no
  // `metadata`; a bad select 400s and left account_slug blank). Prefer the
  // immutable `slug` column when present; fall back to wiki_sync path.
  const select =
    table === "accounts"
      ? "name,slug,extraction_metadata,agent_state"
      : table === "contacts"
        ? "full_name,slug,extraction_metadata,agent_state"
        : "name,slug,agent_state,extraction_metadata";
  const { data, error } = await sb
    .from(table)
    .select(select)
    .eq("id", id.trim())
    .limit(1)
    .maybeSingle();
  if (error || !data) {
    if (error) console.error("fkWikiMeta", table, id, error.message);
    return { slug: null, name: null };
  }
  const row = data as Record<string, unknown>;
  const dbSlug =
    typeof row.slug === "string" && row.slug.trim()
      ? row.slug.trim().toLowerCase()
      : null;
  const nameCol = table === "contacts" ? "full_name" : "name";
  const nameRaw = row[nameCol];
  return {
    slug: dbSlug || slugFromWikiPath(wikiPathFromMetaRow(row)),
    name: typeof nameRaw === "string" && nameRaw.trim() ? nameRaw : null,
  };
}

export async function getEntity(
  sb: Sb,
  recordTable: string,
  recordId: string,
): Promise<EntityRecord> {
  const key = String(recordTable || "").toLowerCase();
  const cfg = ENTITY_CFG[key];
  if (!cfg || !recordId.trim()) {
    throw new Error("record_table and record_id required");
  }

  const { data, error } = await sb
    .from(cfg.table)
    .select(cfg.select)
    .eq("id", recordId.trim())
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(errMsg(error, "entity_get failed"));
  if (!data) throw new Error("not_found");

  const row = data as unknown as Record<string, unknown>;
  const wikiPath = wikiPathFromMetaRow(row);
  const related: EntityChip[] = [];
  let activity: EntityActivityRow[] = [];

  // Party-roles Phase 1c: ONE ROW, ONE CHIP.
  //
  // A project can name the same account in more than one role — and on every
  // populated row in prod today it does: all 3 projects that set
  // client_account_id set it EQUAL to account_id (which is exactly why the
  // party-roles design freezes that column as a duplicate of the sold-to). The
  // account leg below and the client leg further down then pushed two chips for
  // one account, so the drawer rendered the same company twice.
  //
  // This collapses by (type, id) and keeps the FIRST chip's name, because the
  // legs run in order of decreasing authority: the plain account chip is the
  // sold-to and its unqualified name is the right label. A same-id chip arriving
  // later is a redundant role, not a second entity. Different accounts in
  // different roles still render as separate chips — this dedupes identity, not
  // roles.
  const seenChips = new Set<string>();
  const pushChip = (chip: EntityChip) => {
    const key = `${chip.type}:${chip.id}`;
    if (seenChips.has(key)) return;
    seenChips.add(key);
    related.push(chip);
  };

  // Populate fk_slug form keys + display names for drawer / edit form.
  if (cfg.table === "contacts" || cfg.table === "deals" || cfg.table === "projects") {
    const acct = await fkWikiMeta(sb, "accounts", row.account_id);
    if (acct.slug) row.account_slug = acct.slug;
    if (acct.name) row.account_name = acct.name;
    if (typeof row.account_id === "string" && row.account_id) {
      pushChip({
        type: "account",
        id: row.account_id,
        name: acct.name || "account",
      });
    }
  }
  if (cfg.table === "deals" || cfg.table === "projects") {
    const camp = await fkWikiMeta(sb, "campaigns", row.campaign_id);
    if (camp.slug) row.campaign_slug = camp.slug;
    if (camp.name) row.campaign_name = camp.name;
    if (typeof row.campaign_id === "string" && row.campaign_id) {
      pushChip({
        type: "campaign",
        id: row.campaign_id,
        name: camp.name || "campaign",
      });
    }
    // Party-role accounts (party-roles Phase 1b). Names feed EntityLookupPills;
    // chips still dedupe by (type, id) so a role that equals sold-to does not
    // double the Related tab — the Lookups section shows each role separately.
    const endCust = await fkWikiMeta(sb, "accounts", row.end_customer_account_id);
    if (endCust.slug) row.end_customer_account_slug = endCust.slug;
    if (endCust.name) row.end_customer_account_name = endCust.name;
    if (typeof row.end_customer_account_id === "string" && row.end_customer_account_id) {
      pushChip({
        type: "account",
        id: row.end_customer_account_id,
        name: endCust.name ? `${endCust.name} (end customer)` : "end customer",
      });
    }
    const billTo = await fkWikiMeta(sb, "accounts", row.bill_to_account_id);
    if (billTo.slug) row.bill_to_account_slug = billTo.slug;
    if (billTo.name) row.bill_to_account_name = billTo.name;
    if (typeof row.bill_to_account_id === "string" && row.bill_to_account_id) {
      pushChip({
        type: "account",
        id: row.bill_to_account_id,
        name: billTo.name ? `${billTo.name} (bill-to)` : "bill-to account",
      });
    }
  }
  if (cfg.table === "deals") {
    const partner = await fkWikiMeta(sb, "accounts", row.referring_partner_account_id);
    if (partner.slug) row.referring_partner_account_slug = partner.slug;
    if (partner.name) row.referring_partner_account_name = partner.name;
    if (
      typeof row.referring_partner_account_id === "string" &&
      row.referring_partner_account_id
    ) {
      pushChip({
        type: "account",
        id: row.referring_partner_account_id,
        name: partner.name ? `${partner.name} (partner)` : "referring partner",
      });
    }
  }
  if (cfg.table === "projects") {
    const deal = await fkWikiMeta(sb, "deals", row.deal_id);
    if (deal.slug) row.deal_slug = deal.slug;
    if (deal.name) row.deal_name = deal.name;
    if (typeof row.deal_id === "string" && row.deal_id) {
      pushChip({ type: "deal", id: row.deal_id, name: deal.name || "deal" });
    }
    const client = await fkWikiMeta(sb, "accounts", row.client_account_id);
    if (client.slug) row.client_account_slug = client.slug;
    if (client.name) row.client_account_name = client.name;
    if (typeof row.client_account_id === "string" && row.client_account_id) {
      pushChip({
        type: "account",
        id: row.client_account_id,
        name: client.name ? `${client.name} (client)` : "client account",
      });
    }
  }
  if (cfg.table === "territories") {
    const partner = await fkWikiMeta(sb, "accounts", row.partner_account_id);
    if (partner.slug) row.partner_account_slug = partner.slug;
    if (partner.name) row.partner_account_name = partner.name;
    if (typeof row.partner_account_id === "string" && row.partner_account_id) {
      pushChip({
        type: "account",
        id: row.partner_account_id,
        name: partner.name ? `${partner.name} (partner)` : "partner account",
      });
    }
    const parent = await fkWikiMeta(sb, "territories", row.parent_id);
    if (parent.slug) row.parent_slug = parent.slug;
    if (parent.name) row.parent_name = parent.name;
    if (typeof row.parent_id === "string" && row.parent_id) {
      pushChip({
        type: "territory",
        id: row.parent_id,
        name: parent.name || "parent territory",
      });
    }
  }

  try {
    activity = await recentActivity(sb, cfg.table, recordId.trim());
  } catch {
    /* activity list best-effort */
  }

  try {
    if (cfg.table === "accounts") {
      // Related-list tabs in the account drawer (Salesforce-style) need more
      // than the old 5-chip cap, plus campaigns via campaign_members.
      const ACCOUNT_RELATED_LIMIT = 25;
      const accountId = recordId.trim();

      // Decaying intent (T####### Phase 2 item 8) — computed on read, never a
      // stored column, so it is fetched here rather than via ENTITY_CFG's
      // select list. Best-effort: the drawer still renders fine without it.
      try {
        const { data: intentLevel } = await sb.rpc("account_intent_level", {
          p_account_id: accountId,
        });
        const { data: intentScore } = await sb.rpc("account_intent_score", {
          p_account_id: accountId,
        });
        if (typeof intentLevel === "string") row.intent_level = intentLevel;
        if (typeof intentScore === "number") row.intent_score = intentScore;
      } catch {
        /* intent is a nice-to-have annotation, never a hard drawer failure */
      }
      const [{ data: kids }, { data: dls }, { data: prjs }, { data: campMembers }] =
        await Promise.all([
          sb
            .from("contacts")
            .select("id,full_name")
            .eq("account_id", accountId)
            // Masters only: an account's people list must not show one person
            // twice because they have two addresses. Subs are reachable from the
            // master's Identities panel (contact-canonical rollup §4.4).
            //
            // `canonical_link_kind IS NULL` is exactly "is a master" — PostgREST
            // cannot compare two columns, and Phase 1's VALIDATED CHECK makes the
            // two predicates equivalent by construction:
            //   (canonical_contact_id =  id AND canonical_link_kind IS NULL)
            //   OR (canonical_contact_id <> id AND canonical_link_kind IN (...))
            .is("canonical_link_kind", null)
            .order("updated_at", { ascending: false })
            .limit(ACCOUNT_RELATED_LIMIT),
          sb
            .from("deals")
            .select("id,name")
            .eq("account_id", accountId)
            .order("updated_at", { ascending: false })
            .limit(ACCOUNT_RELATED_LIMIT),
          sb
            .from("projects")
            .select("id,name")
            .eq("account_id", accountId)
            .order("updated_at", { ascending: false })
            .limit(ACCOUNT_RELATED_LIMIT),
          sb
            .from("campaign_members")
            .select("campaign_id")
            .eq("account_id", accountId)
            .order("status_changed_at", { ascending: false })
            .limit(ACCOUNT_RELATED_LIMIT),
        ]);
      for (const c of kids || []) {
        related.push({
          type: "contact",
          id: String(c.id),
          name: (c.full_name as string) || "contact",
        });
      }
      for (const d of dls || []) {
        related.push({
          type: "deal",
          id: String(d.id),
          name: (d.name as string) || "deal",
        });
      }
      for (const p of prjs || []) {
        related.push({
          type: "project",
          id: String(p.id),
          name: (p.name as string) || "project",
        });
      }
      const campIds = [
        ...new Set(
          (campMembers || [])
            .map((m) => m.campaign_id as string | null)
            .filter((v): v is string => Boolean(v)),
        ),
      ];
      if (campIds.length) {
        const { data: camps } = await sb
          .from("campaigns")
          .select("id,name")
          .in("id", campIds);
        const nameById = new Map(
          (camps || []).map((c) => [String(c.id), (c.name as string) || ""]),
        );
        for (const id of campIds) {
          related.push({
            type: "campaign",
            id,
            name: nameById.get(id) || "campaign",
          });
        }
      }
    } else if (cfg.table === "contacts") {
      // Related-list tabs: campaigns via membership; deals/projects via employer.
      const RELATED_LIMIT = 25;
      const contactId = recordId.trim();
      const accountId =
        typeof row.account_id === "string" && row.account_id.trim()
          ? row.account_id.trim()
          : null;
      const [{ data: campMembers }, { data: dls }, { data: prjs }] =
        await Promise.all([
          sb
            .from("campaign_members")
            .select("campaign_id")
            .eq("contact_id", contactId)
            .order("status_changed_at", { ascending: false })
            .limit(RELATED_LIMIT),
          accountId
            ? sb
                .from("deals")
                .select("id,name")
                .eq("account_id", accountId)
                .order("updated_at", { ascending: false })
                .limit(RELATED_LIMIT)
            : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
          accountId
            ? sb
                .from("projects")
                .select("id,name")
                .eq("account_id", accountId)
                .order("updated_at", { ascending: false })
                .limit(RELATED_LIMIT)
            : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
        ]);
      for (const d of dls || []) {
        related.push({
          type: "deal",
          id: String(d.id),
          name: (d.name as string) || "deal",
        });
      }
      for (const p of prjs || []) {
        related.push({
          type: "project",
          id: String(p.id),
          name: (p.name as string) || "project",
        });
      }
      const campIds = [
        ...new Set(
          (campMembers || [])
            .map((m) => m.campaign_id as string | null)
            .filter((v): v is string => Boolean(v)),
        ),
      ];
      if (campIds.length) {
        const { data: camps } = await sb
          .from("campaigns")
          .select("id,name")
          .in("id", campIds);
        const nameById = new Map(
          (camps || []).map((c) => [String(c.id), (c.name as string) || ""]),
        );
        for (const id of campIds) {
          related.push({
            type: "campaign",
            id,
            name: nameById.get(id) || "campaign",
          });
        }
      }
    } else if (cfg.table === "deals") {
      const RELATED_LIMIT = 25;
      const dealId = recordId.trim();
      const accountId =
        typeof row.account_id === "string" && row.account_id.trim()
          ? row.account_id.trim()
          : null;
      const [{ data: prjs }, { data: kids }] = await Promise.all([
        sb
          .from("projects")
          .select("id,name")
          .eq("deal_id", dealId)
          .order("updated_at", { ascending: false })
          .limit(RELATED_LIMIT),
        accountId
          ? sb
              .from("contacts")
              .select("id,full_name")
              .eq("account_id", accountId)
              .is("canonical_link_kind", null)
              .order("updated_at", { ascending: false })
              .limit(RELATED_LIMIT)
          : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
      ]);
      for (const c of kids || []) {
        related.push({
          type: "contact",
          id: String(c.id),
          name: (c.full_name as string) || "contact",
        });
      }
      for (const p of prjs || []) {
        related.push({
          type: "project",
          id: String(p.id),
          name: (p.name as string) || "project",
        });
      }
      // campaign chip already pushed from campaign_id above when present
    } else if (cfg.table === "campaigns") {
      const RELATED_LIMIT = 25;
      const campaignId = recordId.trim();
      const [{ data: members }, { data: prjs }, { data: dls }] = await Promise.all([
        sb
          .from("campaign_members")
          .select("id,contact_id,account_id,member_status")
          .eq("campaign_id", campaignId)
          .order("status_changed_at", { ascending: false })
          .limit(RELATED_LIMIT),
        sb
          .from("projects")
          .select("id,name")
          .eq("campaign_id", campaignId)
          .order("updated_at", { ascending: false })
          .limit(RELATED_LIMIT),
        sb
          .from("deals")
          .select("id,name")
          .eq("campaign_id", campaignId)
          .order("updated_at", { ascending: false })
          .limit(RELATED_LIMIT),
      ]);
      const cIds = (members || [])
        .map((m) => m.contact_id as string | null)
        .filter((v): v is string => Boolean(v));
      const aIds = (members || [])
        .map((m) => m.account_id as string | null)
        .filter((v): v is string => Boolean(v));
      const [cNames, aNames] = await Promise.all([
        cIds.length
          ? sb.from("contacts").select("id,full_name").in("id", cIds)
          : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
        aIds.length
          ? sb.from("accounts").select("id,name").in("id", aIds)
          : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
      ]);
      const cById = new Map(
        (cNames.data || []).map((c) => [String(c.id), (c.full_name as string) || ""]),
      );
      const aById = new Map(
        (aNames.data || []).map((a) => [String(a.id), (a.name as string) || ""]),
      );
      for (const m of members || []) {
        if (m.contact_id) {
          related.push({
            type: "contact",
            id: String(m.contact_id),
            name: cById.get(String(m.contact_id)) || "member contact",
          });
        } else if (m.account_id) {
          related.push({
            type: "account",
            id: String(m.account_id),
            name: aById.get(String(m.account_id)) || "member account",
          });
        }
      }
      for (const p of prjs || []) {
        related.push({
          type: "project",
          id: String(p.id),
          name: (p.name as string) || "project",
        });
      }
      for (const d of dls || []) {
        related.push({
          type: "deal",
          id: String(d.id),
          name: (d.name as string) || "deal",
        });
      }
    }
  } catch {
    /* related lists best-effort */
  }

  try {
    if (cfg.table === "territories") {
      const territoryId = recordId.trim();
      const { data: coverageRows } = await sb
        .from("territory_coverage")
        .select("territory_id,contact_id,role,product,notes")
        .eq("territory_id", territoryId);

      const contactIds = [
        ...new Set(
          (coverageRows || [])
            .map((cov) => cov.contact_id as string)
            .filter((id) => typeof id === "string" && id.trim()),
        ),
      ];
      const contactNameById = new Map<string, string>();
      if (contactIds.length > 0) {
        const { data: contacts } = await sb
          .from("contacts")
          .select("id,full_name")
          .in("id", contactIds);
        for (const contact of contacts || []) {
          const id = contact.id as string;
          const fullName = contact.full_name as string | null;
          if (id) contactNameById.set(id, fullName?.trim() || "");
        }
      }

      row.coverage = (coverageRows || []).map((cov) => ({
        contact_id: cov.contact_id,
        role: cov.role ?? null,
        product: cov.product ?? null,
        full_name: contactNameById.get(String(cov.contact_id)) || null,
      }));
      for (const cov of coverageRows || []) {
        if (!cov.contact_id) continue;
        const nm = contactNameById.get(String(cov.contact_id)) || "contact";
        related.push({
          type: "contact",
          id: String(cov.contact_id),
          name: cov.role ? `${nm} (${cov.role})` : nm,
        });
      }

      if (row.partner_account_id) {
        const { data: partner } = await sb
          .from("accounts")
          // slug: the DB-direct CRUD form's fk_slug display value (W3-A,
          // lib/entityDbFields.ts dbFieldDisplayValue) — additive column read,
          // does not affect the legacy wiki-path (which never reads it).
          .select("name,slug")
          .eq("id", String(row.partner_account_id))
          .limit(1)
          .maybeSingle();
        if (partner?.name) row.partner_account_name = partner.name;
        if (partner?.slug) row.partner_account_slug = partner.slug;
        related.push({
          type: "account",
          id: String(row.partner_account_id),
          name: partner?.name ? `${partner.name} (partner)` : "partner",
        });
      }

      const [{ data: terrAccts }, { data: terrCamps }] = await Promise.all([
        sb
          .from("account_territories")
          .select("account_id")
          .eq("territory_id", territoryId)
          .limit(5),
        sb
          .from("campaign_territories")
          .select("campaign_id")
          .eq("territory_id", territoryId)
          .limit(5),
      ]);
      const taIds = (terrAccts || [])
        .map((r) => r.account_id as string | null)
        .filter((v): v is string => Boolean(v));
      const tcIds = (terrCamps || [])
        .map((r) => r.campaign_id as string | null)
        .filter((v): v is string => Boolean(v));
      if (taIds.length) {
        const { data: accts } = await sb
          .from("accounts")
          .select("id,name")
          .in("id", taIds);
        for (const a of accts || []) {
          related.push({
            type: "account",
            id: String(a.id),
            name: (a.name as string) || "account",
          });
        }
      }
      if (tcIds.length) {
        const { data: camps } = await sb
          .from("campaigns")
          .select("id,name")
          .in("id", tcIds);
        for (const c of camps || []) {
          related.push({
            type: "campaign",
            id: String(c.id),
            name: (c.name as string) || "campaign",
          });
        }
      }
    } else if (cfg.table === "campaign_members") {
      if (row.campaign_id) {
        const { data: campaign } = await sb
          .from("campaigns")
          .select("name")
          .eq("id", String(row.campaign_id))
          .limit(1)
          .maybeSingle();
        if (campaign?.name) row.campaign_name = campaign.name;
        related.push({
          type: "campaign",
          id: String(row.campaign_id),
          name: campaign?.name || "campaign",
        });
      }

      if (row.contact_id) {
        const { data: contact } = await sb
          .from("contacts")
          .select("full_name")
          .eq("id", String(row.contact_id))
          .limit(1)
          .maybeSingle();
        row.target_type = "contact";
        row.target_name = contact?.full_name ?? null;
        related.push({
          type: "contact",
          id: String(row.contact_id),
          name: contact?.full_name || "contact",
        });
      } else if (row.account_id) {
        const { data: account } = await sb
          .from("accounts")
          .select("name")
          .eq("id", String(row.account_id))
          .limit(1)
          .maybeSingle();
        row.target_type = "account";
        row.target_name = account?.name ?? null;
        related.push({
          type: "account",
          id: String(row.account_id),
          name: account?.name || "account",
        });
      }
    } else if (cfg.table === "sdr_prospects") {
      if (row.campaign_id) {
        const { data: campaign } = await sb
          .from("campaigns")
          .select("name")
          .eq("id", String(row.campaign_id))
          .limit(1)
          .maybeSingle();
        if (campaign?.name) row.campaign_name = campaign.name;
        related.push({
          type: "campaign",
          id: String(row.campaign_id),
          name: campaign?.name || "campaign",
        });
      }
      if (row.contact_id) {
        const { data: contact } = await sb
          .from("contacts")
          .select("full_name")
          .eq("id", String(row.contact_id))
          .limit(1)
          .maybeSingle();
        related.push({
          type: "contact",
          id: String(row.contact_id),
          name: contact?.full_name || "contact",
        });
      }
      if (row.account_id) {
        const { data: account } = await sb
          .from("accounts")
          .select("name")
          .eq("id", String(row.account_id))
          .limit(1)
          .maybeSingle();
        related.push({
          type: "account",
          id: String(row.account_id),
          name: account?.name || "account",
        });
      }
    }
  } catch {
    /* enrichment best-effort — base record still useful */
  }

  let displayName: string | null = null;
  if (cfg.table === "campaign_members" && row.target_name != null) {
    displayName = String(row.target_name);
  } else if (cfg.table === "sdr_prospects") {
    const company =
      row.company_name_raw != null ? String(row.company_name_raw).trim() : "";
    const role = row.role_title != null ? String(row.role_title).trim() : "";
    if (company && role) displayName = `${company} — ${role}`;
    else displayName = company || role || null;
  } else {
    const nameVal = row[cfg.nameCol];
    displayName = nameVal != null ? String(nameVal) : null;
  }

  let work: RelatedWork | null = null;
  try {
    work = await loadRelatedWorkOne(sb, {
      type: singularLinkType(cfg.table),
      id: recordId.trim(),
      wikiPath,
    });
  } catch (e) {
    console.error(
      "getEntity.relatedWork",
      e instanceof Error ? e.message : e,
    );
  }

  // Projects reached only through a linked task's `project_id` — a
  // personal/desk task can carry no account/contact FK on `projects` at all
  // (e.g. "Home"), so the account_id-based project lookups above miss it.
  // Surface those too on the contact/account Projects tab; final dedupe
  // below drops anything already pushed via account_id.
  if ((cfg.table === "contacts" || cfg.table === "accounts") && work) {
    try {
      const seenProjectIds = new Set(
        related.filter((c) => c.type === "project").map((c) => c.id),
      );
      const taskProjectIds = [
        ...new Set(
          (work.allTasks ?? work.tasks)
            .map((t) => t.project_id)
            .filter(
              (id): id is string =>
                typeof id === "string" && id.trim().length > 0,
            ),
        ),
      ].filter((id) => !seenProjectIds.has(id));
      if (taskProjectIds.length) {
        const { data: taskProjects } = await sb
          .from("projects")
          .select("id,name")
          .in("id", taskProjectIds);
        for (const p of taskProjects || []) {
          related.push({
            type: "project",
            id: String(p.id),
            name: (p.name as string) || "project",
          });
        }
      }
    } catch {
      /* task-derived projects best-effort */
    }
  }

  // Dedupe chips by type:id, keep insertion order.
  const seen = new Set<string>();
  const relatedDeduped = related.filter((c) => {
    const k = `${c.type}:${c.id}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  let canonical: ContactCanonical | null = null;
  if (cfg.table === "contacts") {
    canonical = await contactCanonical(sb, recordId.trim());
  }

  return {
    record_table: cfg.table,
    record_id: recordId.trim(),
    name: displayName,
    wiki_path: wikiPath,
    record: row,
    related: relatedDeduped,
    activity,
    work,
    canonical,
  };
}

export function tickSummary(t: HeartbeatTick): string {
  const p = (t.payload || {}) as Record<string, unknown>;
  if (t.kind === "bootstrap") return "bootstrap ok";
  if (p.skipped_reason) return `skipped: ${String(p.skipped_reason)}`;
  const dispatched = p.jobs_dispatched != null ? String(p.jobs_dispatched) : "?";
  const considered = p.jobs_considered != null ? String(p.jobs_considered) : "?";
  const unbound =
    p.jobs_skipped_unbound != null ? ` · unbound ${String(p.jobs_skipped_unbound)}` : "";
  return `dispatched ${dispatched} / considered ${considered}${unbound}`;
}

/* -------------------------------------------------------------------------
 * WS-0 — job-liveness + queue-depth monitor.
 *
 * Reads the dedicated RPC `public.cockpit_job_liveness()`
 * (supabase/migrations/(earlier migration)), not
 * `cockpit_data` — same reasoning as `getMeetingPipelineHealth`: cockpit_data
 * is redefined wholesale on every change and does not need to carry this.
 *
 * Every field is nullable. A fresh environment where the monitor has not
 * ticked yet renders as "no data yet", NOT as zero/healthy — which is the
 * exact confusion this whole workstream exists to eliminate.
 * ---------------------------------------------------------------------- */

export type JobLivenessSummary = {
  as_of?: string | null;
  open_alerts?: number | null;
  open_info?: number | null;
  routine_streaks?: number | null;
  crons_disabled?: number | null;
  crons_disabled_unexplained?: number | null;
  cron_failure_streaks?: number | null;
  queue_breaches?: number | null;
  oldest_open_hours?: number | null;
  /** > 0 means the thresholds are agent placeholders awaiting the operator's decision. */
  thresholds_provisional?: number | null;
};

export type JobLivenessThreshold = {
  key: string;
  value: number;
  unit?: string | null;
  applies_to?: string | null;
  needs_joe_decision?: boolean | null;
  is_placeholder?: boolean | null;
  notes?: string | null;
};

export type JobLivenessFinding = {
  id?: string;
  check_kind?: string | null;
  subject?: string | null;
  severity?: string | null;
  headline?: string | null;
  observed_value?: number | null;
  threshold_value?: number | null;
  first_seen_at?: string | null;
  last_seen_at?: string | null;
  observation_count?: number | null;
  escalated_at?: string | null;
  open_hours?: number | null;
};

export type JobLivenessCron = {
  jobname?: string | null;
  schedule?: string | null;
  active?: boolean | null;
  consecutive_failures?: number | null;
  last_status?: string | null;
  last_message?: string | null;
  disable_reason?: string | null;
  disable_disposition?: string | null;
  breach?: string | null;
  severity?: string | null;
};

export type JobLivenessQueue = {
  queue_name?: string | null;
  queue_length?: number | null;
  oldest_age_hours?: number | null;
  total_messages?: number | null;
  breach?: string | null;
};

export type JobLivenessRoutine = {
  routine_slug?: string | null;
  total_runs?: number | null;
  error_runs?: number | null;
  success_runs?: number | null;
  last_success?: string | null;
  last_run?: string | null;
  consecutive_errors?: number | null;
  hours_since_run?: number | null;
  is_scheduled?: boolean | null;
  breach?: string | null;
  last_error?: string | null;
};

export type JobLiveness = {
  generated_at?: string | null;
  in_business_window?: boolean | null;
  summary: JobLivenessSummary;
  thresholds: JobLivenessThreshold[];
  findings: JobLivenessFinding[];
  routines: JobLivenessRoutine[];
  crons: JobLivenessCron[];
  queues: JobLivenessQueue[];
};

const EMPTY_JOB_LIVENESS: JobLiveness = {
  summary: {},
  thresholds: [],
  findings: [],
  routines: [],
  crons: [],
  queues: [],
};

export async function getJobLiveness(sb: Sb): Promise<JobLiveness> {
  const { data, error } = await sb.rpc("cockpit_job_liveness", {});
  if (error) {
    console.error("getJobLiveness", error.message);
    return EMPTY_JOB_LIVENESS;
  }
  const row = (data as JobLiveness | null) || null;
  if (!row) return EMPTY_JOB_LIVENESS;
  return {
    generated_at: row.generated_at ?? null,
    in_business_window: row.in_business_window ?? null,
    summary: row.summary || {},
    thresholds: row.thresholds || [],
    findings: row.findings || [],
    routines: row.routines || [],
    crons: row.crons || [],
    queues: row.queues || [],
  };
}
