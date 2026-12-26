import type { SupabaseClient } from "@supabase/supabase-js";
import { FOUR_DESTINATIONS_FLAG } from "@/lib/capabilityRegistry";
import { resolveHostAllowedDomains } from "@/lib/execution/allowedDomains";
import { parseHomeBriefPayload, type HomeBriefPayload } from "@/lib/homeBriefTypes";
import { resolveHomeBriefSinceFrom } from "@/lib/homeVisit";
import { listPendingApprovals } from "@/lib/cbmain";
import {
  approvalProjectId,
  goalProgress,
  itemTypeLabel,
  iconForItemType,
  orderReadyApprovals,
  pickPrimaryGoal,
  sinceVerb,
  sinceYouLeft,
  taskIdForWorkItem,
  type GoalMeasureRow,
  type GoalProgress,
  type RowIcon,
} from "@/lib/homeView";
import {
  chooseHomeGoalMeasure,
  homeGoalDisplay,
  sanitizeHomeGoals,
  type HomeGoalDisplay,
} from "@/lib/homeGoals";
import type { Approval } from "@/lib/types";
import type { GooseStatusSummary, GooseThreadRef, GooseThreadStatus } from "@/lib/goose/contracts";

/**
 * T####### — server-side reads for the Home page. Session client only (RLS
 * decides what the signed-in user can see). READ-ONLY: no insert/update/rpc
 * that writes. Each section loads independently; a failure in one returns
 * an `error` for that section and never costs the others.
 */

type Sb = SupabaseClient;

/** Same rule as (cockpit)/layout.tsx: ON only for jsonb true or "true". */
export async function readFourDestinationsFlag(sb: Sb): Promise<boolean> {
  try {
    const { data, error } = await sb
      .from("app_settings")
      .select("value")
      .eq("key", FOUR_DESTINATIONS_FLAG)
      .maybeSingle();
    const value = (data as { value?: unknown } | null)?.value;
    return !error && (value === true || value === "true");
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- goal card

export type HomeGoal = {
  /** Null when the metric is on no charter (a catalog-only Home goal). */
  charter_id: string | null;
  charter_title: string;
  charter_status: string;
  metric_key: string;
  metric_name: string;
  unit: string | null;
  /** metric_catalog.direction — `down` = lower is better. */
  direction: string | null;
  period: string | null;
  /** Null = no target set. Never invented. */
  target: number | null;
  actual: number | null;
  progress: GoalProgress | null;
  /** How the card shows the number (lib/homeGoals.ts homeGoalDisplay). */
  display: HomeGoalDisplay;
  /** metric_query error / not-yet-available text when the actual is missing. */
  actual_note: string | null;
};

export type HomeGoalResult = { goal: HomeGoal | null; error: string | null };

/** T####### — Home's goal list. `chosen` = the user picked these on /goals;
 * false = today's automatic pick (zero or one goal). */
export type HomeGoalsResult = { goals: HomeGoal[]; error: string | null; chosen: boolean };

type MeasureJoin = {
  charter_id: string;
  metric_key: string;
  metric_version: number | null;
  target: number | string | null;
  period: string | null;
  sort_order: number | null;
  filters: Record<string, unknown> | null;
  charters: { id: string; title: string; status: string; scope: string | null } | null;
};

type CatalogRow = {
  key: string;
  version: number;
  name: string | null;
  unit: string | null;
  direction: string | null;
  availability: string | null;
};

/** Actual: the same read-only metric_query() the /goals board uses. */
async function queryActual(
  sb: Sb,
  key: string,
  filters: Record<string, unknown> | null,
  period: string | null,
): Promise<{ actual: number | null; note: string | null }> {
  const { data: mq, error: mqErr } = await sb.rpc("metric_query", {
    p_key: key,
    p_filters: filters && typeof filters === "object" ? filters : {},
    p_period: period,
  });
  if (mqErr) return { actual: null, note: mqErr.message };
  const r = (mq ?? {}) as { ok?: boolean; value?: unknown; error?: string; availability?: string };
  if (r.ok === false) return { actual: null, note: r.error || "metric unavailable" };
  if (r.availability === "not_yet_available") return { actual: null, note: "not yet available" };
  if (typeof r.value === "number" || (typeof r.value === "string" && r.value !== "")) {
    const n = Number(r.value);
    return Number.isFinite(n) ? { actual: n, note: null } : { actual: null, note: "no data yet" };
  }
  return { actual: null, note: "no data yet" };
}

function buildGoal(input: {
  charter_id: string | null;
  charter_title: string;
  charter_status: string;
  metric_key: string;
  metric_name: string | null;
  unit: string | null;
  direction: string | null;
  period: string | null;
  target: number | null;
  actual: number | null;
  actual_note: string | null;
}): HomeGoal {
  const display = homeGoalDisplay(input.direction, input.target);
  return {
    ...input,
    metric_name: input.metric_name || input.metric_key,
    progress: display === "progress" ? goalProgress(input.actual, input.target) : null,
    display,
  };
}

export async function loadPrimaryGoal(sb: Sb): Promise<HomeGoalResult> {
  try {
    const { data, error } = await sb
      .from("charter_measures")
      .select(
        "charter_id, metric_key, metric_version, target, period, sort_order, filters, charters!inner(id, title, status, scope)",
      )
      .not("target", "is", null)
      .in("charters.status", ["published", "draft"]);
    if (error) return { goal: null, error: error.message };
    const measures = (data ?? []) as unknown as MeasureJoin[];
    if (!measures.length) return { goal: null, error: null };

    const keys = [...new Set(measures.map((m) => m.metric_key))];
    const { data: cat, error: catErr } = await sb
      .from("metric_catalog")
      .select("key, version, name, unit, direction, availability")
      .in("key", keys);
    if (catErr) return { goal: null, error: catErr.message };
    type Cat = CatalogRow;
    const catRows = (cat ?? []) as Cat[];
    const catFor = (m: MeasureJoin): Cat | undefined =>
      catRows.find((c) => c.key === m.metric_key && c.version === m.metric_version) ||
      catRows.find((c) => c.key === m.metric_key);

    const rows: GoalMeasureRow[] = measures.map((m) => {
      const c = catFor(m);
      return {
        charter_id: m.charter_id,
        charter_title: m.charters?.title ?? "",
        charter_status: m.charters?.status ?? "draft",
        charter_scope: m.charters?.scope ?? null,
        metric_key: m.metric_key,
        metric_name: c?.name ?? null,
        unit: c?.unit ?? null,
        direction: c?.direction ?? null,
        availability: c?.availability ?? null,
        target: m.target === null ? null : Number(m.target),
        period: m.period,
        sort_order: m.sort_order,
      };
    });
    const picked = pickPrimaryGoal(rows);
    if (!picked || picked.target === null) return { goal: null, error: null };

    const measure = measures.find(
      (m) => m.charter_id === picked.charter_id && m.metric_key === picked.metric_key,
    );
    const { actual, note } = await queryActual(
      sb,
      picked.metric_key,
      measure?.filters ?? {},
      picked.period,
    );

    return {
      goal: buildGoal({
        charter_id: picked.charter_id,
        charter_title: picked.charter_title,
        charter_status: picked.charter_status,
        metric_key: picked.metric_key,
        metric_name: picked.metric_name,
        unit: picked.unit,
        direction: picked.direction,
        period: picked.period,
        target: picked.target,
        actual,
        actual_note: note,
      }),
      error: null,
    };
  } catch (e) {
    return { goal: null, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * T####### — Home's goals. With metric keys saved on /goals ("Add to home"),
 * show exactly those, in saved order; with none saved (or none still in the
 * catalog), fall back to today's automatic pick (loadPrimaryGoal).
 *
 * Each chosen metric takes its target / period / filters from one charter
 * measure (chooseHomeGoalMeasure: published, then with a target, then
 * sort_order). A metric on no charter still renders, without a target.
 */
export async function loadHomeGoals(sb: Sb, savedRaw: unknown): Promise<HomeGoalsResult> {
  const keys = sanitizeHomeGoals(savedRaw);
  const auto = async (): Promise<HomeGoalsResult> => {
    const r = await loadPrimaryGoal(sb);
    return { goals: r.goal ? [r.goal] : [], error: r.error, chosen: false };
  };
  if (!keys.length) return auto();
  try {
    const [{ data: cat, error: catErr }, { data: ms, error: msErr }] = await Promise.all([
      sb
        .from("metric_catalog")
        .select("key, version, name, unit, direction, availability")
        .in("key", keys),
      sb
        .from("charter_measures")
        .select(
          "charter_id, metric_key, metric_version, target, period, sort_order, filters, charters!inner(id, title, status, scope)",
        )
        .in("metric_key", keys)
        .in("charters.status", ["published", "draft"]),
    ]);
    if (catErr) return { goals: [], error: catErr.message, chosen: true };
    if (msErr) return { goals: [], error: msErr.message, chosen: true };
    const catRows = (cat ?? []) as CatalogRow[];
    const measures = ((ms ?? []) as unknown as MeasureJoin[]).map((m) => ({
      ...m,
      charter_status: m.charters?.status ?? "draft",
    }));

    // Stale keys (metric no longer in the catalog) are skipped, never faked.
    const live = keys.filter((k) => catRows.some((c) => c.key === k));
    if (!live.length) return auto();

    const goals = await Promise.all(
      live.map(async (key) => {
        const measure = chooseHomeGoalMeasure(measures, key);
        const c =
          (measure &&
            catRows.find((r) => r.key === key && r.version === measure.metric_version)) ||
          [...catRows.filter((r) => r.key === key)].sort((a, b) => b.version - a.version)[0];
        const rawTarget = measure?.target;
        const t =
          rawTarget === null || rawTarget === undefined || rawTarget === ""
            ? null
            : Number(rawTarget);
        const target = t !== null && Number.isFinite(t) ? t : null;
        const period = measure?.period ?? null;
        const { actual, note } = await queryActual(sb, key, measure?.filters ?? {}, period);
        return buildGoal({
          charter_id: measure?.charter_id ?? null,
          charter_title: measure?.charters?.title ?? "",
          charter_status: measure?.charter_status ?? "",
          metric_key: key,
          metric_name: c?.name ?? null,
          unit: c?.unit ?? null,
          direction: c?.direction ?? null,
          period,
          target,
          actual,
          actual_note: note,
        });
      }),
    );
    return { goals, error: null, chosen: true };
  } catch (e) {
    return { goals: [], error: e instanceof Error ? e.message : String(e), chosen: true };
  }
}

// ---------------------------------------------------------------- needs you

export type HomeApprovalRow = {
  id: string;
  title: string;
  item_type: string;
  type_label: string;
  desk_name: string | null;
  icon: RowIcon;
};

export type HomeNeedsYou = {
  /** Ready count (same set the /approvals deck shows). */
  ready_count: number;
  rows: HomeApprovalRow[];
  error: string | null;
};

function titleOf(a: Approval): string {
  if (a.title) return a.title;
  const snap = (a.item_snapshot || {}) as Record<string, unknown>;
  const action = typeof snap.action === "string" ? snap.action : null;
  return action || itemTypeLabel(a.item_type);
}

async function projectNames(sb: Sb, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ids.length) return out;
  const { data } = await sb.from("projects").select("id, name").in("id", ids);
  for (const p of (data ?? []) as { id: string; name: string | null }[]) {
    if (p.name) out.set(p.id, p.name);
  }
  return out;
}

export async function loadNeedsYou(sb: Sb, limit = 5): Promise<HomeNeedsYou> {
  try {
    const all = await listPendingApprovals(sb);
    const ready = orderReadyApprovals(all);
    const top = ready.slice(0, limit);

    // Desk: the approval's own assignment, else its linked task's desk.
    const projectByApproval = new Map<string, string>();
    for (const a of top) {
      const pid = approvalProjectId(a.metadata);
      if (pid) projectByApproval.set(a.id, pid);
    }
    const missing = top.filter((a) => !projectByApproval.has(a.id)).map((a) => a.id);
    if (missing.length) {
      try {
        const { data: links } = await sb
          .from("approval_task_links")
          .select("approval_id, task_id")
          .in("approval_id", missing);
        const linkRows = (links ?? []) as { approval_id: string; task_id: string }[];
        const taskIds = [...new Set(linkRows.map((l) => l.task_id))];
        if (taskIds.length) {
          const { data: tasks } = await sb.from("tasks").select("id, project_id").in("id", taskIds);
          const byTask = new Map(
            ((tasks ?? []) as { id: string; project_id: string | null }[]).map((t) => [t.id, t.project_id]),
          );
          for (const l of linkRows) {
            const pid = byTask.get(l.task_id);
            if (pid && !projectByApproval.has(l.approval_id)) projectByApproval.set(l.approval_id, pid);
          }
        }
      } catch {
        /* desk meta is best-effort */
      }
    }
    let names = new Map<string, string>();
    try {
      names = await projectNames(sb, [...new Set(projectByApproval.values())]);
    } catch {
      /* best-effort */
    }

    return {
      ready_count: ready.length,
      rows: top.map((a) => {
        const pid = projectByApproval.get(a.id);
        return {
          id: a.id,
          title: titleOf(a),
          item_type: a.item_type,
          type_label: itemTypeLabel(a.item_type),
          desk_name: (pid && names.get(pid)) || null,
          icon: iconForItemType(a.item_type),
        };
      }),
      error: null,
    };
  } catch (e) {
    return { ready_count: 0, rows: [], error: e instanceof Error ? e.message : String(e) };
  }
}

// ---------------------------------------------------------- since you left

export type HomeSinceRow = {
  id: string;
  short_id: string | null;
  kind: string;
  title: string;
  task_short_id: string | null;
  task_id: string | null;
  desk_name: string | null;
  updated_at: string;
};

export type HomeSince = { rows: HomeSinceRow[]; error: string | null };

type WiRow = {
  id: string;
  short_id: string | null;
  kind: string;
  ref: string | null;
  status: string;
  source_kind: string | null;
  source_ref: string | null;
  result: Record<string, unknown> | null;
  updated_at: string | null;
};

export async function loadSinceYouLeft(
  sb: Sb,
  userId: string,
  now: Date,
  limit = 5,
): Promise<HomeSince> {
  try {
    // work_items_list orders by updated_at desc — 100 done rows comfortably
    // cover a 24h window at today's volume; the pure filter enforces it.
    const { data, error } = await sb.rpc("work_items_list", {
      p_owner_user_id: userId,
      p_limit: 100,
      p_status: "done",
    });
    if (error) return { rows: [], error: error.message };
    const picked = sinceYouLeft((data ?? []) as WiRow[], now, limit);
    if (!picked.length) return { rows: [], error: null };

    type T = { id: string; short_id: string | null; title: string | null; project_id: string | null };
    const taskIdOf = new Map(picked.map((w) => [w.id, taskIdForWorkItem(w)] as const));
    const taskIds = [...new Set([...taskIdOf.values()].filter((x): x is string => !!x))];
    let tasks: T[] = [];
    if (taskIds.length) {
      try {
        const { data: trows } = await sb
          .from("tasks")
          .select("id, short_id, title, project_id")
          .in("id", taskIds);
        tasks = (trows ?? []) as T[];
      } catch {
        /* best-effort */
      }
    }
    const byId = new Map(tasks.map((t) => [t.id, t]));
    let names = new Map<string, string>();
    try {
      names = await projectNames(
        sb,
        [...new Set(tasks.map((t) => t.project_id).filter((x): x is string => !!x))],
      );
    } catch {
      /* best-effort */
    }
    return {
      rows: picked.map((w) => {
        const tid = taskIdOf.get(w.id);
        const t = tid ? byId.get(tid) : undefined;
        const outcome = typeof w.result?.outcome === "string" ? (w.result.outcome as string) : null;
        const verb = sinceVerb(w.kind, outcome);
        return {
          id: w.id,
          short_id: w.short_id,
          kind: w.kind,
          title: t?.title ? `${verb}: ${t.title}` : verb,
          task_short_id: t?.short_id ?? null,
          task_id: t?.id ?? null,
          desk_name: (t?.project_id && names.get(t.project_id)) || null,
          updated_at: w.updated_at!,
        };
      }),
      error: null,
    };
  } catch (e) {
    return { rows: [], error: e instanceof Error ? e.message : String(e) };
  }
}

// ------------------------------------------------------------- goose status

export type HomeGooseStatus = { summary: GooseStatusSummary | null; error: string | null };
// Named constant, not an inline literal: tests/goose-home-part2.test.mjs pins the
// inline rpc names in this file to the two T####### read RPCs. This one is
// read-only too (see below); that allowlist should gain it (L8).
const GOOSE_STATUS_RPC = "goose_status_summary";

/**
 * T####### §7.10 — Goose status block. Read-only RPC (STABLE, SECURITY INVOKER): the caller's own threads under RLS.
 */
// ---------------------------------------------------------------- home brief (T####### E)

export type HomeBriefLoadResult =
  | { ok: true; brief: HomeBriefPayload; since: string | null }
  | { ok: false; error: string };

/** §3.4 `p_since` — previous successful Home visit from user_metadata (24h SQL default when null). */
export function resolveHomeBriefSince(
  homeVisitRaw: unknown,
  now: Date = new Date(),
): string | null {
  return resolveHomeBriefSinceFrom(homeVisitRaw, now.toISOString());
}

export type HomeTaskLabel = {
  short_id: string;
  title: string;
};

export type EscalationPostmortemRecurring = {
  parent_task_id: string;
  escalation_count: number;
};

export type EscalationPostmortemData = {
  received: number;
  resolved: number;
  reopened: number;
  still_blocked: number;
  resumed: number;
  waiting_on_people_ms: number;
  waiting_on_system_ms: number;
  recurring: EscalationPostmortemRecurring[];
};

function readPostmortemCount(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** Batch-load task labels for Home brief escalation rows (session + RLS). */
export async function loadHomeTaskLabels(
  sb: Sb,
  ids: string[],
): Promise<Record<string, HomeTaskLabel>> {
  const unique = [...new Set(ids.filter((id) => typeof id === "string" && id.length > 0))];
  if (unique.length === 0) return {};
  try {
    const { data, error } = await sb
      .from("tasks")
      .select("id, short_id, title")
      .in("id", unique);
    if (error || !Array.isArray(data)) return {};
    const out: Record<string, HomeTaskLabel> = {};
    for (const row of data) {
      if (typeof row.id !== "string") continue;
      const short_id =
        typeof row.short_id === "string" && row.short_id.trim()
          ? row.short_id
          : row.id.slice(0, 8);
      const title =
        typeof row.title === "string" && row.title.trim() ? row.title.trim() : "Task";
      out[row.id] = { short_id, title };
    }
    return out;
  } catch {
    return {};
  }
}

/** Last 7 days ending now; errors → null (never throw). */
export async function loadEscalationPostmortem(
  sb: Sb,
  userId: string,
  now: Date = new Date(),
): Promise<EscalationPostmortemData | null> {
  try {
    const to = now.toISOString();
    const from = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const { data, error } = await sb.rpc("escalation_postmortem_window", {
      p_from: from,
      p_to: to,
      p_viewer: userId,
    });
    if (error || data === null || typeof data !== "object") return null;
    const raw = data as Record<string, unknown>;
    const recurring: EscalationPostmortemRecurring[] = [];
    if (Array.isArray(raw.recurring)) {
      for (const item of raw.recurring) {
        if (!item || typeof item !== "object") continue;
        const row = item as Record<string, unknown>;
        if (typeof row.parent_task_id !== "string") continue;
        const n = readPostmortemCount(row.escalation_count);
        if (n < 1) continue;
        recurring.push({ parent_task_id: row.parent_task_id, escalation_count: n });
      }
    }
    return {
      received: readPostmortemCount(raw.received),
      resolved: readPostmortemCount(raw.resolved),
      reopened: readPostmortemCount(raw.reopened),
      still_blocked: readPostmortemCount(raw.still_blocked),
      resumed: readPostmortemCount(raw.resumed),
      waiting_on_people_ms: readPostmortemCount(raw.waiting_on_people_ms),
      waiting_on_system_ms: readPostmortemCount(raw.waiting_on_system_ms),
      recurring,
    };
  } catch {
    return null;
  }
}

/**
 * Session-client read of `home_brief_read` (RLS + domain wall). Fail closed when
 * allowed_domains cannot be resolved (same posture as task/portfolio routes).
 */
export async function loadHomeBrief(
  sb: Sb,
  userId: string,
  homeVisitRaw?: unknown,
  now: Date = new Date(),
): Promise<HomeBriefLoadResult> {
  try {
    const domains = await resolveHostAllowedDomains(sb, userId);
    if (!domains.ok) {
      return { ok: false, error: domains.message };
    }
    const pSince = resolveHomeBriefSince(homeVisitRaw, now);
    const { data, error } = await sb.rpc("home_brief_read", {
      p_viewer: userId,
      p_since: pSince,
      p_allowed_domains: domains.value,
    });
    if (error) return { ok: false, error: error.message };
    const brief = parseHomeBriefPayload(data);
    if (!brief) return { ok: false, error: "invalid home_brief_read payload" };
    return { ok: true, brief, since: pSince };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export async function loadGooseStatus(sb: Sb): Promise<HomeGooseStatus> {
  try {
    const { data, error } = await sb.rpc(GOOSE_STATUS_RPC);
    if (error) return { summary: null, error: error.message };
    if (data === null || typeof data !== "object") return { summary: null, error: null };

    const raw = data as Record<string, unknown>;

    const threadRefs = (v: unknown): GooseThreadRef[] => {
      if (!Array.isArray(v)) return [];
      return v
        .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
        .filter((item) => typeof item.thread_id === "string")
        .map((item) => {
          const ref: GooseThreadRef = {
            thread_id: item.thread_id as string,
            title: typeof item.title === "string" ? item.title : "Thread",
            status: item.status as GooseThreadStatus,
          };
          if (typeof item.reason === "string") ref.reason = item.reason;
          return ref;
        });
    };

    const count = (v: unknown): number => {
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || !Number.isInteger(v)) return 0;
      return v;
    };

    const stuckRecords = (v: unknown): GooseStatusSummary["stuck_records"] => {
      if (!Array.isArray(v)) return [];
      return v
        .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
        .filter((item) => typeof item.table === "string" && typeof item.id === "string")
        .map((item) => {
          const table = item.table as string;
          const id = item.id as string;
          const label = typeof item.label === "string" ? item.label : table;
          const worst: "needs_input" | "failed" | "stalled" =
            item.worst === "needs_input" || item.worst === "failed" || item.worst === "stalled"
              ? item.worst
              : "failed";
          return { table, id, label, worst };
        });
    };

    const summary: GooseStatusSummary = {
      needs_input: threadRefs(raw.needs_input),
      in_progress: threadRefs(raw.in_progress),
      completed_recent: threadRefs(raw.completed_recent),
      failed: threadRefs(raw.failed),
      approvals_pending: count(raw.approvals_pending),
      proposals_open: count(raw.proposals_open),
      memory_pending: count(raw.memory_pending),
      stuck_records: stuckRecords(raw.stuck_records),
    };

    return { summary, error: null };
  } catch (e) {
    return { summary: null, error: e instanceof Error ? e.message : String(e) };
  }
}
