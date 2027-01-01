/**
 * T####### — Goose look, part 2: pure view helpers for the Home page
 * (greeting, goal card, Needs you, Since you left).
 *
 * No path-alias imports on purpose: tests import this file directly under
 * node's type stripping (same convention as approvalQueueView.ts). Nothing
 * here reads or writes the database.
 */

// ---------------------------------------------------------------------------
// Greeting
// ---------------------------------------------------------------------------

export const HOME_TZ = "America/Los_Angeles";

/** Hour 0–23 of `now` in `tz`. */
export function hourInTz(now: Date, tz: string = HOME_TZ): number {
  const h = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "numeric",
    hourCycle: "h23",
  }).format(now);
  const n = Number(h);
  return Number.isFinite(n) ? n % 24 : now.getUTCHours();
}

export function partOfDay(hour: number): "morning" | "afternoon" | "evening" {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 18) return "afternoon";
  return "evening";
}

/** "WEDNESDAY, DECEMBER 16" — the eyebrow line, in `tz`. */
export function dateEyebrow(now: Date, tz: string = HOME_TZ): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "long",
    month: "long",
    day: "numeric",
  })
    .format(now)
    .toUpperCase();
}

/**
 * First name for the greeting: auth user_metadata (full_name / name /
 * first_name) first, else the email local-part ("owner@…" → "the operator"). Never
 * invents a name — falls back to "there".
 */
export function firstNameFor(
  email: string | null | undefined,
  meta: Record<string, unknown> | null | undefined,
): string {
  const pick = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const full = pick(meta?.first_name) || pick(meta?.full_name) || pick(meta?.name);
  if (full) return full.split(/\s+/)[0];
  const local = (email || "").split("@")[0].split(/[._+-]/)[0];
  if (!local) return "there";
  return local.charAt(0).toUpperCase() + local.slice(1);
}

export function greetingLine(name: string, hour: number): string {
  return `Good ${partOfDay(hour)}, ${name}.`;
}

/** "N decisions need you." — singular/plural, and an explicit zero state. */
export function decisionsLine(n: number): string {
  if (n <= 0) return "Nothing needs a decision from you right now.";
  return `${n} decision${n === 1 ? "" : "s"} need${n === 1 ? "s" : ""} you.`;
}

// ---------------------------------------------------------------------------
// Goal card — source: charter_measures (target) × metric_query (actual)
// ---------------------------------------------------------------------------

export type GoalMeasureRow = {
  charter_id: string;
  charter_title: string;
  charter_status: string;
  charter_scope: string | null;
  metric_key: string;
  metric_name: string | null;
  unit: string | null;
  direction: string | null;
  availability: string | null;
  target: number | null;
  period: string | null;
  sort_order: number | null;
};

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * The one primary goal. Rules (stated in the PR so QA can re-derive it):
 *  1. only measures with a real, positive target (no invented numbers);
 *  2. only direction `up` (a "remaining to target" bar is meaningless for a
 *     count we want to drive down);
 *  3. metric availability must not be `not_yet_available`;
 *  4. published charters beat drafts; then the charter's own sort_order;
 *     then metric_key for a stable tiebreak.
 * Returns null when nothing qualifies → the card renders its empty state.
 */
export function pickPrimaryGoal(rows: GoalMeasureRow[]): GoalMeasureRow | null {
  const eligible = rows.filter((r) => {
    const t = num(r.target);
    return (
      t !== null &&
      t > 0 &&
      (r.direction || "up") === "up" &&
      r.availability !== "not_yet_available"
    );
  });
  if (!eligible.length) return null;
  const statusRank = (s: string) => (s === "published" ? 0 : 1);
  eligible.sort(
    (a, b) =>
      statusRank(a.charter_status) - statusRank(b.charter_status) ||
      (a.sort_order ?? 9999) - (b.sort_order ?? 9999) ||
      a.metric_key.localeCompare(b.metric_key),
  );
  const g = eligible[0];
  return { ...g, target: num(g.target) };
}

export type GoalProgress = {
  actual: number;
  target: number;
  /** 0–100, clamped, rounded — width of the bar. */
  pct: number;
  /** max(target − actual, 0). */
  remaining: number;
};

export function goalProgress(actual: number | null, target: number | null): GoalProgress | null {
  const a = num(actual);
  const t = num(target);
  if (a === null || t === null || t <= 0) return null;
  const pct = Math.max(0, Math.min(100, Math.round((a / t) * 100)));
  return { actual: a, target: t, pct, remaining: Math.max(t - a, 0) };
}

export function formatGoalValue(v: number, unit: string | null | undefined): string {
  const rounded = Math.round(v * 10) / 10;
  const s = rounded.toLocaleString("en-US");
  if (unit === "percent") return `${s}%`;
  if (unit === "usd" || unit === "currency") return `$${s}`;
  return s;
}

/** "This week" / "This month" / "This quarter" — the period chip. */
export function periodLabel(period: string | null | undefined): string {
  switch ((period || "").toLowerCase()) {
    case "day":
      return "Today";
    case "week":
      return "This week";
    case "month":
      return "This month";
    case "quarter":
      return "This quarter";
    case "year":
      return "This year";
    default:
      return period ? period : "";
  }
}

// ---------------------------------------------------------------------------
// Needs you — same order as the /approvals deck
// ---------------------------------------------------------------------------

type QueueLike = {
  id: string;
  created_at: string;
  dep_state?: string;
  queue_hidden?: boolean;
  queue_rank?: number;
};

/** Same rule as approvalQueueView.isQueueHidden (kept local: no imports). */
export function isHiddenFromQueue(r: { dep_state?: string; queue_hidden?: boolean }): boolean {
  return typeof r.queue_hidden === "boolean" ? r.queue_hidden : r.dep_state === "waiting";
}

/**
 * Ready approvals in /approvals deck order (mirrors SwipeDeck.load): drop
 * hidden (waiting AND unranked) cards; keep the server order when both cards
 * carry a queue_rank, else oldest first; then ranked cards before unranked,
 * by rank. The server list is already dependency-sorted (listPendingApprovals).
 */
export function orderReadyApprovals<T extends QueueLike>(rows: T[]): T[] {
  const visible = rows
    .filter((a) => !isHiddenFromQueue(a))
    .slice()
    .sort((a, b) =>
      typeof a.queue_rank === "number" && typeof b.queue_rank === "number"
        ? 0
        : new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
    );
  const hasAny = visible.some((r) => typeof r.queue_rank === "number");
  if (!hasAny) return visible;
  return visible
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const ar = a.r.queue_rank ?? Number.MAX_SAFE_INTEGER;
      const br = b.r.queue_rank ?? Number.MAX_SAFE_INTEGER;
      return ar !== br ? ar - br : a.i - b.i;
    })
    .map((x) => x.r);
}

/**
 * Short human label for an approval item_type (subset of the /approvals chip
 * labels — ApprovalsList.tsx is a client module, so its map can't be called
 * from this server-rendered page). Unknown types fall back to the humanized key.
 */
const ITEM_TYPE_LABELS: Record<string, string> = {
  merge_proposal: "Merge",
  scorecard_action: "Scorecard",
  wiki_stage2_flag: "Stage-2",
  wiki_recommendation: "Recommendation",
  wiki_task_open: "Open task",
  wiki_task_proposed: "Proposed task",
  wiki_commitment: "Commitment",
  task_promote: "Promote",
  task_close_ack: "Close ack",
  graph_entity_create: "Entity create",
  graph_entity_update: "Entity update",
  graph_entity_merge: "Entity merge",
  graph_entity_link: "Entity link",
  project_create: "New project",
  content_publish: "Send content",
  pr_merge: "PR merge",
};

export function itemTypeLabel(itemType: string | null | undefined): string {
  const t = itemType || "";
  if (ITEM_TYPE_LABELS[t]) return ITEM_TYPE_LABELS[t];
  const h = t.replace(/_/g, " ").trim();
  return h ? h.charAt(0).toUpperCase() + h.slice(1) : "Approval";
}

export type RowIcon = "doc" | "people" | "task" | "merge" | "pr" | "chat" | "spark" | "check";

/** Icon tile for a Needs-you row, by approval item_type. */
export function iconForItemType(itemType: string | null | undefined): RowIcon {
  const t = (itemType || "").toLowerCase();
  if (t.includes("merge")) return "merge";
  if (t.includes("pr_") || t.includes("pull") || t === "task_close_ack") return "pr";
  if (t.includes("contact") || t.includes("people") || t.includes("access")) return "people";
  if (t.includes("task")) return "task";
  if (t.includes("question") || t.includes("social") || t.includes("x_") || t.includes("reply")) return "chat";
  if (t.includes("entity") || t.includes("enrich") || t.includes("graph")) return "spark";
  if (t.includes("brief") || t.includes("doc") || t.includes("content") || t.includes("newsletter")) return "doc";
  return "check";
}

/** project_id an approval is assigned to, from its metadata (no lookup). */
export function approvalProjectId(meta: Record<string, unknown> | null | undefined): string | null {
  const m = meta || {};
  const a = (m.assignment || null) as Record<string, unknown> | null;
  const pick = (v: unknown) => (typeof v === "string" && v ? v : null);
  return pick(a?.project_id) || pick(m.project_id) || pick(m.desk_project_id);
}

// ---------------------------------------------------------------------------
// Since you left — completed work items in the window
// ---------------------------------------------------------------------------

export const SINCE_WINDOW_HOURS = 24;

/**
 * Completed (`done`) work items updated inside the window, newest first,
 * capped. Last-visit is not tracked anywhere today, so the window is the
 * last 24h (spec fallback).
 */
export function sinceYouLeft<T extends { status: string; updated_at: string | null }>(
  rows: T[],
  now: Date,
  limit = 5,
  hours = SINCE_WINDOW_HOURS,
): T[] {
  const cutoff = now.getTime() - hours * 3600_000;
  return rows
    .filter((r) => r.status === "done" && r.updated_at && Date.parse(r.updated_at) >= cutoff)
    .sort((a, b) => Date.parse(b.updated_at!) - Date.parse(a.updated_at!))
    .slice(0, limit);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * Task a completed work item belongs to: source_ref when source_kind is
 * `task`, else the uuid prefix of `ref` (QA/review tickets use
 * `<task_id>:qa:<n>` / `<task_id>:review:<n>`). Null for non-task lanes.
 */
export function taskIdForWorkItem(w: {
  kind: string;
  ref?: string | null;
  source_kind?: string | null;
  source_ref?: string | null;
}): string | null {
  if (w.source_kind === "task" && w.source_ref && UUID_RE.test(w.source_ref)) return w.source_ref;
  if (/^task(-|$)/.test(w.kind) && w.ref) {
    const m = w.ref.match(UUID_RE);
    if (m) return m[0];
  }
  return null;
}

/** What happened, from the work item kind + its check-in outcome. */
export function sinceVerb(kind: string, outcome: string | null | undefined): string {
  const o = (outcome || "").toLowerCase();
  if (kind === "task-qa") return o === "fail" ? "QA failed" : o === "pass" ? "QA passed" : "QA finished";
  if (kind === "task-review") {
    if (o === "approve") return "Review approved";
    if (o === "reject") return "Review rejected";
    if (o === "needs_joe") return "Review needs you";
    return "Review finished";
  }
  if (kind === "task" || kind === "build") {
    if (o === "submitted") return "Submitted";
    if (o === "blocked") return "Blocked";
    return "Finished";
  }
  if (kind === "cos-escalation") return "Escalation resolved";
  const h = kind.replace(/[-_]/g, " ");
  return h ? h.charAt(0).toUpperCase() + h.slice(1) + " finished" : "Finished";
}

/** "3h ago" / "25m ago" / "just now". */
export function timeAgo(iso: string | null | undefined, now: Date): string {
  if (!iso) return "";
  const ms = now.getTime() - Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const m = Math.floor(ms / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

// ------------------------------------------------ T####### task-first Home

/** T#######: every list on Home draws at most this many rows and links on to
 * its full list. Display cap only: counts and the greeting stay true. */
export const HOME_LIST_LIMIT = 5;

/** Home shows at most this many ready decisions; the greeting counts all. */
export const HOME_DECISIONS_LIMIT = HOME_LIST_LIMIT;

/** Display cap for any Home list (same shape as decisionsPreview). */
export function homeListPreview<T>(
  items: T[],
  limit: number = HOME_LIST_LIMIT,
): { rows: T[]; total: number; more: boolean } {
  return { rows: items.slice(0, limit), total: items.length, more: items.length > limit };
}

/** Home "Recent": drop anything already pinned, then take the first `limit`. */
export function homeRecentRows<T extends { href: string }>(
  pins: T[],
  recents: T[],
  limit: number = HOME_LIST_LIMIT,
): T[] {
  const pinned = new Set(pins.map((p) => p.href));
  return recents.filter((r) => !pinned.has(r.href)).slice(0, limit);
}

/** Display cap only: `total` stays the true count for the greeting / link. */
export function decisionsPreview<T>(
  items: T[],
  limit: number = HOME_DECISIONS_LIMIT,
): { rows: T[]; total: number; more: boolean } {
  return { rows: items.slice(0, limit), total: items.length, more: items.length > limit };
}

/** Section link: "Inbox", or "All 7 in Inbox" when Home shows only the top 5. */
export function decisionsLinkLabel(total: number, limit: number = HOME_DECISIONS_LIMIT): string {
  return total > limit ? `All ${total} in Inbox` : "Inbox";
}

/** "Dec 24, 2026, 7:01 AM PT" — empty string for a missing/bad timestamp. */
export function formatPtDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  return `${d.toLocaleString("en-US", {
    timeZone: "America/Los_Angeles",
    dateStyle: "medium",
    timeStyle: "short",
  })} PT`;
}

export type HomeSinceRow = {
  key: string;
  /** Null when the row has no task the viewer can open: plain row, no link. */
  taskId: string | null;
  /** Line one for a task row, e.g. "T####### Home: Add to home goal toggle". */
  taskLine: string | null;
  /** The status update, e.g. "QA passed", "Reassigned". */
  status: string;
  /** PT date and time of the update. */
  when: string;
  updatedAt: string;
};

const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/** Status wording for one `home_brief_read` since_last_visit item. */
export function sinceItemStatus(item: Record<string, unknown>): string {
  const kind = str(item.kind) ?? "completed";
  if (kind === "reassigned") return "Reassigned";
  if (kind === "resumed") return "Resumed";
  const workKind = str(item.work_kind);
  // Never "Completed": a finished work item does not mean a finished task.
  return workKind ? sinceVerb(workKind, str(item.outcome)) : "Finished";
}

/**
 * since_last_visit items -> Home rows: one row per task (its newest update),
 * newest first. The SQL already groups; this keeps the page right if it gets
 * an older payload. Rows without a task stay one per item.
 */
export function homeSinceRows(items: Record<string, unknown>[]): HomeSinceRow[] {
  const sorted = items
    .map((item, i) => ({ item, i, t: Date.parse(str(item.updated_at) ?? "") }))
    .sort((a, b) => {
      const ta = Number.isFinite(a.t) ? a.t : -Infinity;
      const tb = Number.isFinite(b.t) ? b.t : -Infinity;
      return tb - ta || a.i - b.i;
    });
  const seen = new Set<string>();
  const rows: HomeSinceRow[] = [];
  for (const { item, i } of sorted) {
    const taskId = str(item.task_id);
    if (taskId) {
      if (seen.has(taskId)) continue;
      seen.add(taskId);
    }
    const shortId = str(item.task_short_id);
    const title = str(item.task_title);
    const updatedAt = str(item.updated_at) ?? "";
    rows.push({
      key: str(item.id) ?? `since-${i}`,
      taskId,
      taskLine: taskId ? [shortId, title ?? (shortId ? null : "Task")].filter(Boolean).join(" ") : null,
      status: sinceItemStatus(item),
      when: formatPtDateTime(updatedAt),
      updatedAt,
    });
  }
  return rows;
}

// ------------------------------------------------ T####### Home escalations

export type HomeEscalationRow = {
  key: string;
  /** Escalation task to open; null when the viewer cannot open it. */
  taskId: string | null;
  /** Line one: "T####### Escalation (blocked): …", or "Escalation". */
  line: string;
  /** "Open" | "Resolved" (empty for an older payload with no state). */
  state: string;
  /** PT date/time: resolved time for a resolved row, received time otherwise. */
  when: string;
};

/**
 * Escalation rows for Home, in the order the RPC returns them (still open
 * first, then newest received). Reads items[0].rows (T####### payload); an
 * older payload without rows falls back to source_ids + task labels.
 */
export function homeEscalationRows(
  items: Record<string, unknown>[],
  sourceIds: string[],
  labels: Record<string, { short_id: string; title: string }> = {},
): HomeEscalationRow[] {
  const rawRows = items[0]?.rows;
  if (Array.isArray(rawRows)) {
    const out: HomeEscalationRow[] = [];
    rawRows.forEach((raw, i) => {
      if (!raw || typeof raw !== "object") return;
      const r = raw as Record<string, unknown>;
      const id = str(r.escalation_id);
      const shortId = str(r.short_id);
      const title = str(r.title);
      const visible = Boolean(shortId || title);
      const resolved = str(r.state) === "resolved";
      out.push({
        key: id ?? `esc-${i}`,
        taskId: visible && id ? id : null,
        line: visible ? [shortId, title].filter(Boolean).join(" ") : "Escalation",
        state: resolved ? "Resolved" : "Open",
        when: formatPtDateTime(resolved ? str(r.resolved_at) : str(r.received_at)),
      });
    });
    return out;
  }
  return sourceIds.map((id) => {
    const l = labels[id];
    return {
      key: id,
      taskId: l ? id : null,
      line: l ? [l.short_id, l.title].filter(Boolean).join(" ") : "Escalation",
      state: "",
      when: "",
    };
  });
}

/** Escalations "see all" link: the full /escalations list is admin-only, so
 * members keep the blocked-work view. */
export function escalationsLink(isAdmin: boolean): { href: string; label: string } {
  return isAdmin
    ? { href: "/escalations", label: "All escalations" }
    : { href: "/tasks?view=blocked", label: "Blocked work" };
}

// ------------------------------------------------ T####### Your open tasks

export type HomeOpenTaskRow = {
  key: string;
  taskId: string;
  /** Line one: "T####### Home: Your open tasks". */
  taskLine: string;
  /** Line two: "Todo · Due Jan 5, 2027" / "Overdue, was due …" / "No due date". */
  meta: string;
};

const OPEN_STATUS_LABELS: Record<string, string> = {
  backlog: "Backlog",
  todo: "Todo",
  doing: "Doing",
  qa: "QA",
  stuck: "Stuck",
  review: "Review",
};

/** "Jan 5, 2027" in `tz`; empty string for a missing/bad timestamp. Due dates
 * are stored as end of day in that zone, so another zone can show the wrong day. */
export function formatDueDate(iso: string | null | undefined, tz: string = HOME_TZ): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  return d.toLocaleDateString("en-US", {
    timeZone: tz,
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** "Due Jan 5, 2027", "Overdue, was due Jan 5, 2027" or "No due date". */
export function dueLabel(
  iso: string | null | undefined,
  now: Date,
  tz: string = HOME_TZ,
): string {
  const date = formatDueDate(iso, tz);
  if (!date) return "No due date";
  return Date.parse(iso as string) < now.getTime() ? `Overdue, was due ${date}` : `Due ${date}`;
}

/**
 * my_open_tasks items -> Home rows, in the RPC's order (due date ascending,
 * no due date last), at most `limit`. Items with no task id are dropped.
 */
export function homeOpenTaskRows(
  items: Record<string, unknown>[],
  now: Date,
  limit: number = HOME_LIST_LIMIT,
  tz: string = HOME_TZ,
): HomeOpenTaskRow[] {
  const rows: HomeOpenTaskRow[] = [];
  for (const item of items) {
    const taskId = str(item.task_id);
    if (!taskId) continue;
    const shortId = str(item.task_short_id);
    const title = str(item.task_title);
    const status = str(item.status);
    const statusLabel = status ? (OPEN_STATUS_LABELS[status] ?? status) : null;
    const due = dueLabel(str(item.due_date), now, tz);
    rows.push({
      key: taskId,
      taskId,
      taskLine: [shortId, title ?? (shortId ? null : "Task")].filter(Boolean).join(" "),
      meta: [statusLabel, due].filter(Boolean).join(" · "),
    });
    if (rows.length >= limit) break;
  }
  return rows;
}
