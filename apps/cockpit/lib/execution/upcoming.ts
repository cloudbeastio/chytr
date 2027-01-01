/**
 * T####### — the Tasks "Upcoming" view: open tasks grouped by the day they are
 * due, in the time zone the tasks route sends (lib/cockpitTimeZone.ts, T#######).
 * Pure — no React, no fetch — so the day grouping and its boundary are unit-tested.
 *
 * A `due_date` is a timestamptz. A task due 11 PM PT on Jan 6 is stored as
 * 07:00Z on Jan 7; bucketing by the UTC date would put it on the wrong day, so
 * every day key here is computed in the view's time zone.
 */

import type { ExecSummary } from "./types.ts";

export const UPCOMING_TIME_ZONE = "America/Los_Angeles";
/** Days shown after Today (Today + 14 = 15 day headings). */
export const UPCOMING_DAYS_AHEAD = 14;
/** Stages the view lists. done / cancelled are left out. */
export const UPCOMING_STATUSES = ["backlog", "todo", "doing", "qa", "review", "stuck"] as const;

/** The minimum task shape the grouping reads. */
export type UpcomingTaskLike = {
  id: string;
  status: string;
  due_date?: string | null;
  hidden_until?: string | null;
  task_type?: string | null;
  created_by?: string | null;
  metadata?: Record<string, unknown> | null;
};

/** Origins that mark a scheduled-routine template or one of its occurrences. */
const ROUTINE_ORIGIN_KINDS = new Set([
  "routine_occurrence",
  "scheduled_definition",
  "scheduled_fire",
]);
/** `tasks.created_by` stamped by the scheduled/routine minters. */
const ROUTINE_MINTERS = new Set(["task_scheduled_fire", "routine_mint_occurrence"]);

const dayKeyFormatters = new Map<string, Intl.DateTimeFormat>();
function dayKeyFormatter(timeZone: string): Intl.DateTimeFormat {
  let f = dayKeyFormatters.get(timeZone);
  if (!f) {
    // en-CA renders YYYY-MM-DD.
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    dayKeyFormatters.set(timeZone, f);
  }
  return f;
}

/** `YYYY-MM-DD` of an instant in `timeZone`; null for a missing/bad value. */
export function dayKey(
  value: string | Date | null | undefined,
  timeZone: string = UPCOMING_TIME_ZONE,
): string | null {
  if (value == null || value === "") return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const parts = dayKeyFormatter(timeZone).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Calendar arithmetic on a `YYYY-MM-DD` key (no time zone involved). */
export function addDaysToKey(key: string, days: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

/** "Today", "Tomorrow", else "Mon, Jan 5". */
export function dayLabel(key: string, todayKey: string): string {
  if (key === todayKey) return "Today";
  if (key === addDaysToKey(todayKey, 1)) return "Tomorrow";
  const [y, m, d] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** True when a task is a scheduled-routine template or occurrence. */
export function isRoutineTask(
  t: UpcomingTaskLike,
  summary?: Pick<ExecSummary, "origin"> | null,
): boolean {
  if (t.task_type === "scheduled") return true;
  if (t.created_by && ROUTINE_MINTERS.has(t.created_by)) return true;
  const md = t.metadata ?? {};
  if (md.routine_name != null && md.occurrence_slot != null) return true;
  if (summary?.origin?.kind && ROUTINE_ORIGIN_KINDS.has(summary.origin.kind)) return true;
  return false;
}

/** Hidden = `hidden_until` still in the future. */
export function isHiddenNow(t: UpcomingTaskLike, now: Date): boolean {
  if (!t.hidden_until) return false;
  const h = Date.parse(t.hidden_until);
  return Number.isFinite(h) && h > now.getTime();
}

/** "Hidden until Jan 7, 9:00 AM" in the view's time zone. */
export function hiddenUntilLabel(
  hiddenUntil: string,
  timeZone: string = UPCOMING_TIME_ZONE,
): string {
  const d = new Date(hiddenUntil);
  if (Number.isNaN(d.getTime())) return "Hidden";
  const s = new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(d);
  return `Hidden until ${s}`;
}

export type UpcomingDay<T> = { key: string; label: string; tasks: T[] };

export type UpcomingGroups<T> = {
  todayKey: string;
  /** Due before today. Collapsed by default. */
  overdue: T[];
  /** Today, Tomorrow, then each day through today + daysAhead — always all of them. */
  days: UpcomingDay<T>[];
  /** Due after the last day shown. Not rendered; kept so counts add up. */
  later: T[];
  /** No due date. Shown as one line at the bottom. */
  noDue: T[];
};

/**
 * Group open tasks by due day in `timeZone`. Done / cancelled, archived and
 * scheduled-routine tasks are dropped; hidden tasks are KEPT (the view marks
 * them). Within a group, rows sort by due instant then title.
 */
export function groupUpcoming<T extends UpcomingTaskLike & { title?: string | null }>(
  tasks: readonly T[],
  now: Date,
  opts: {
    timeZone?: string;
    daysAhead?: number;
    summaries?: ReadonlyMap<string, Pick<ExecSummary, "origin">>;
  } = {},
): UpcomingGroups<T> {
  const timeZone = opts.timeZone ?? UPCOMING_TIME_ZONE;
  const daysAhead = opts.daysAhead ?? UPCOMING_DAYS_AHEAD;
  const todayKey = dayKey(now, timeZone) as string;
  const lastKey = addDaysToKey(todayKey, daysAhead);
  const open = new Set<string>(UPCOMING_STATUSES);

  const days: UpcomingDay<T>[] = [];
  const byKey = new Map<string, UpcomingDay<T>>();
  for (let i = 0; i <= daysAhead; i++) {
    const key = addDaysToKey(todayKey, i);
    const day = { key, label: dayLabel(key, todayKey), tasks: [] as T[] };
    days.push(day);
    byKey.set(key, day);
  }
  const out: UpcomingGroups<T> = { todayKey, overdue: [], days, later: [], noDue: [] };

  const seen = new Set<string>();
  for (const t of tasks) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    if (!open.has(t.status)) continue;
    if (t.metadata?.archived === true) continue;
    if (isRoutineTask(t, opts.summaries?.get(t.id))) continue;
    const key = dayKey(t.due_date, timeZone);
    if (!key) out.noDue.push(t);
    else if (key < todayKey) out.overdue.push(t);
    else if (key > lastKey) out.later.push(t);
    else byKey.get(key)?.tasks.push(t);
  }

  const byDue = (a: T, b: T) => {
    const da = a.due_date ? Date.parse(a.due_date) : 0;
    const db = b.due_date ? Date.parse(b.due_date) : 0;
    if (da !== db) return da - db;
    return String(a.title ?? "").localeCompare(String(b.title ?? ""));
  };
  out.overdue.sort(byDue);
  for (const d of days) d.tasks.sort(byDue);
  out.noDue.sort((a, b) => String(a.title ?? "").localeCompare(String(b.title ?? "")));
  return out;
}

/** Row markers, read from the same execution summary the drawer renders. */
export function upcomingMarkers(summary: ExecSummary | null | undefined): {
  blocked: boolean;
  cardWaiting: boolean;
} {
  if (!summary) return { blocked: false, cardWaiting: false };
  return {
    blocked: summary.blockers.some((b) => b.kind === "dependency"),
    cardWaiting: summary.pending_decisions.some(
      (d) => d.item_type === "task_promote" || d.item_type === "wiki_task_proposed",
    ),
  };
}
