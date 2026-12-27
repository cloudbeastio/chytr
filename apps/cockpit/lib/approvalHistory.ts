/**
 * T####### — pure helpers for the compact Approvals surface (Review / Waiting
 * queue labels and the read-only History list).
 *
 * No path-alias imports on purpose (same convention as approvalQueueView.ts),
 * so node tests can import this file directly.
 */

type Row = {
  id: string;
  item_type: string;
  status: string;
  title?: string | null;
  summary?: string | null;
  created_at: string;
  decided_at?: string | null;
  updated_at?: string | null;
  decision_notes?: string | null;
  metadata?: Record<string, unknown> | null;
  close_ack_prs?: Array<{ state?: string | null }>;
  dep_state?: string;
};

/** The dash/History outcome buckets (same values as approvalDashBucket). */
export type HistoryOutcome = "approved" | "backlog" | "rejected";

export function historyOutcome(a: Pick<Row, "status" | "metadata">): HistoryOutcome | null {
  if (a.status === "approved") return "approved";
  if (a.status === "rejected") {
    return a.metadata?.dismiss_kind === "backlog" ? "backlog" : "rejected";
  }
  return null;
}

/** When the decision happened: decided_at, else updated_at, else created_at. */
export function decidedAt(a: Pick<Row, "decided_at" | "updated_at" | "created_at">): string {
  return a.decided_at || a.updated_at || a.created_at;
}

/** True when the row has no decided_at and the time shown is a fallback. */
export function decidedAtIsFallback(a: Pick<Row, "decided_at">): boolean {
  return !a.decided_at;
}

function time(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
}

/** Newest decision first; id as a stable tiebreak. */
export function sortHistory<T extends Row>(rows: T[]): T[] {
  return rows
    .slice()
    .sort((a, b) => time(decidedAt(b)) - time(decidedAt(a)) || a.id.localeCompare(b.id));
}

/** Dedupe by approval id (first occurrence wins). */
export function dedupeById<T extends { id: string }>(rows: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const r of rows) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    out.push(r);
  }
  return out;
}

function isTaskStart(itemType: string): boolean {
  return itemType === "task_promote" || itemType === "wiki_task_proposed";
}

function isMerge(itemType: string): boolean {
  return itemType === "merge_proposal" || itemType === "graph_entity_merge";
}

function answered(a: Row): boolean {
  return (
    typeof a.decision_notes === "string" && /^\s*selected:/i.test(a.decision_notes)
  );
}

/**
 * Human outcome for a decided row. Backlog dismissals are never shown as
 * rejections (metadata.dismiss_kind = 'backlog').
 */
export function historyOutcomeLabel(a: Row): string {
  const o = historyOutcome(a);
  if (o === "backlog") return isTaskStart(a.item_type) ? "Kept in backlog" : "Dismissed";
  if (o === "approved") {
    if (isTaskStart(a.item_type)) return "Started";
    if (a.item_type === "task_close_ack") return "Merged & closed";
    if (isMerge(a.item_type)) return "Merged";
    if (answered(a)) return "Answered";
    return "Approved";
  }
  if (o === "rejected") {
    if (isTaskStart(a.item_type)) return "Task cancelled";
    if (a.item_type === "task_close_ack") return "Sent back";
    return "Rejected";
  }
  return a.status;
}

/** The primary action a pending card asks for — the queue row's action label. */
export function approvalActionLabel(a: Row): string {
  if (isTaskStart(a.item_type)) return "Start task";
  if (a.item_type === "task_close_ack") {
    const prs = a.close_ack_prs;
    if (prs !== undefined && !prs.some((p) => p.state !== "merged")) return "Close task";
    return "Merge & close";
  }
  if (isMerge(a.item_type)) return "Merge";
  const opts = a.metadata?.options;
  if (a.item_type === "cockpit_question" && Array.isArray(opts) && opts.length) return "Answer";
  return "Approve";
}

/** "Dec 25" (local day) — the History day-group heading. */
export function dayKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Unknown date";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: sameYear(d) ? undefined : "numeric" });
}

function sameYear(d: Date): boolean {
  return d.getFullYear() === new Date().getFullYear();
}

/** "3:21 PM" */
export function clockTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

/** "4m", "3h", "2d", "5w" — compact age for queue rows. */
export function shortAge(iso: string, now = Date.now()): string {
  const t = time(iso);
  if (!t) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h`;
  const d = Math.round(h / 24);
  if (d < 14) return `${d}d`;
  return `${Math.round(d / 7)}w`;
}

/** Groups already-sorted rows by local day, preserving order. */
export function groupByDay<T extends Row>(rows: T[]): Array<{ day: string; rows: T[] }> {
  const out: Array<{ day: string; rows: T[] }> = [];
  for (const r of rows) {
    const day = dayKey(decidedAt(r));
    const last = out[out.length - 1];
    if (last && last.day === day) last.rows.push(r);
    else out.push({ day, rows: [r] });
  }
  return out;
}

/** Case-insensitive search across the visible text of one row. */
export function matchesSearch(haystack: Array<string | null | undefined>, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const text = haystack.filter(Boolean).join("\n").toLowerCase();
  return q.split(/\s+/).every((tok) => text.includes(tok));
}

/** How many decisions History lists with an empty search (T#######). */
export const HISTORY_RECENT_LIMIT = 10;

/**
 * T####### — trim an already filtered, newest-first History list for display.
 * With an empty search it keeps the `limit` most recent rows, plus the
 * deep-linked `focusId` row when that falls outside them (kept in date order,
 * so it lands in its own day group). With a search it returns every match.
 */
export function recentHistory<T extends { id: string }>(
  rows: T[],
  opts: { searching: boolean; focusId?: string | null; limit?: number },
): T[] {
  if (opts.searching) return rows;
  const limit = opts.limit ?? HISTORY_RECENT_LIMIT;
  const head = rows.slice(0, limit);
  const focusId = opts.focusId;
  if (!focusId || head.some((r) => r.id === focusId)) return head;
  const idx = rows.findIndex((r) => r.id === focusId);
  return idx < 0 ? head : [...head, rows[idx]];
}
