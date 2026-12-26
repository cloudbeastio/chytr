/**
 * T####### — approval dependency order, pure helpers.
 *
 * No path-alias imports on purpose: tests import this file directly under
 * node's type stripping (same convention as closeAckPrs.ts).
 *
 * Contract: `public.approval_dependency_state(p_approval_ids)` returns one row
 * per pending approval with dep_state ('ready'|'waiting'|'flagged'),
 * waiting_on, unblocks and queue_rank. Everything here degrades to "ready,
 * original order" when that data is missing.
 */

export type DepRefLite = {
  kind?: string;
  id?: string;
  label?: string;
  reason?: string;
};

export type DepStateRow = {
  approval_id: string;
  dep_state?: string | null;
  waiting_on?: unknown;
  unblocks?: unknown;
  queue_rank?: number | null;
  kicks_off?: unknown;
  // T#######: CoS ranking (absent before the migration lands).
  priority_tier?: string | null;
  priority_rank?: number | null;
  rank_reason?: string | null;
  ready_as_of?: string | null;
  ranked_by?: string | null;
  review_as_of?: string | null;
  new_since_review?: boolean | null;
  queue_group?: number | null;
  queue_hidden?: boolean | null;
};

type Enrichable = {
  id: string;
  dep_state?: "ready" | "waiting" | "flagged";
  waiting_on?: DepRefLite[];
  unblocks?: { id: string; title: string }[];
  queue_rank?: number;
  kicks_off?: unknown[];
  priority_tier?: "do_now" | "today" | "backlog" | "hold" | null;
  priority_rank?: number | null;
  rank_reason?: string | null;
  ready_as_of?: string | null;
  ranked_by?: string | null;
  review_as_of?: string | null;
  new_since_review?: boolean;
  queue_group?: number;
  queue_hidden?: boolean;
};

const TIERS = new Set(["do_now", "today", "backlog", "hold"]);

/** T#######: hidden = waiting AND unranked; falls back to "waiting" when the
 * server predates queue_hidden. */
function hiddenOf(r: { dep_state?: string; queue_hidden?: boolean }): boolean {
  return typeof r.queue_hidden === "boolean" ? r.queue_hidden : r.dep_state === "waiting";
}

function asArray<T>(v: unknown): T[] {
  if (Array.isArray(v)) return v as T[];
  if (typeof v === "string") {
    try {
      const p = JSON.parse(v);
      return Array.isArray(p) ? (p as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** Stamp dep fields onto rows (mutates + returns). Rows without a state row
 * stay untouched (treated as ready everywhere). */
export function applyDependencyState<T extends Enrichable>(
  rows: T[],
  states: DepStateRow[] | null | undefined,
): T[] {
  if (!states?.length) return rows;
  const byId = new Map(states.map((s) => [s.approval_id, s] as const));
  for (const row of rows) {
    const s = byId.get(row.id);
    if (!s) continue;
    const st = s.dep_state;
    row.dep_state = st === "waiting" || st === "flagged" ? st : "ready";
    row.waiting_on = asArray<DepRefLite>(s.waiting_on);
    row.unblocks = asArray<{ id: string; title: string }>(s.unblocks);
    row.kicks_off = asArray<unknown>(s.kicks_off);
    if (typeof s.queue_rank === "number") row.queue_rank = s.queue_rank;
    // T#######: CoS ranking — copied verbatim; the server already folded it
    // into queue_rank, so nothing here re-sorts on it.
    row.priority_tier = TIERS.has(String(s.priority_tier))
      ? (s.priority_tier as Enrichable["priority_tier"])
      : null;
    row.priority_rank = typeof s.priority_rank === "number" ? s.priority_rank : null;
    row.rank_reason = s.rank_reason ?? null;
    row.ready_as_of = s.ready_as_of ?? null;
    row.ranked_by = s.ranked_by ?? null;
    row.review_as_of = s.review_as_of ?? null;
    row.new_since_review = s.new_since_review === true;
    if (typeof s.queue_group === "number") row.queue_group = s.queue_group;
    if (typeof s.queue_hidden === "boolean") row.queue_hidden = s.queue_hidden;
  }
  return rows;
}

/** Stable sort: visible first (hidden = waiting AND unranked, T#######), then
 * queue_rank asc (which already encodes the CoS tier/rank order). Rows with no rank
 * keep their incoming relative order (Array.prototype.sort is stable). */
export function sortByDependencyOrder<T extends Enrichable>(rows: T[]): T[] {
  const hasAny = rows.some((r) => typeof r.queue_rank === "number");
  if (!hasAny) return rows;
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const aw = hiddenOf(a.r) ? 1 : 0;
      const bw = hiddenOf(b.r) ? 1 : 0;
      if (aw !== bw) return aw - bw;
      const ar = a.r.queue_rank ?? Number.MAX_SAFE_INTEGER;
      const br = b.r.queue_rank ?? Number.MAX_SAFE_INTEGER;
      if (ar !== br) return ar - br;
      return a.i - b.i;
    })
    .map((x) => x.r);
}

export function isWaiting(a: { dep_state?: string }): boolean {
  return a.dep_state === "waiting";
}

/** Reasons that flag (rather than merely hold) a card. */
export function isFlaggingReason(reason: unknown): boolean {
  return reason === "rejected" || reason === "cancelled";
}

/** "waiting on A, T####### title" — one line for a card or an error. */
export function waitingOnLabels(
  waitingOn: DepRefLite[] | undefined | null,
): string {
  return (waitingOn ?? [])
    .map((w) => w.label || w.id || "?")
    .join(", ");
}

/** Parse the DETAIL payload of a CB409 error (jsonb text of waiting_on). */
export function parseWaitingDetail(details: unknown): DepRefLite[] {
  if (typeof details !== "string" || !details.trim()) return [];
  return asArray<DepRefLite>(details);
}

/** True when a Postgres/PostgREST error is the dependency guard (CB409). */
export function isWaitingError(
  err: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!err) return false;
  return (
    err.code === "CB409" ||
    /CB409/.test(err.message ?? "") ||
    /approval waiting on/i.test(err.message ?? "")
  );
}

/** Item types a bulk approve skips because of dependency state. */
export function bulkDepSkips(
  states: DepStateRow[] | null | undefined,
  ids: string[],
): Array<{ id: string; reason: "waiting" | "flagged" }> {
  const want = new Set(ids);
  const out: Array<{ id: string; reason: "waiting" | "flagged" }> = [];
  for (const s of states ?? []) {
    if (!want.has(s.approval_id)) continue;
    if (s.dep_state === "waiting") out.push({ id: s.approval_id, reason: "waiting" });
    else if (s.dep_state === "flagged") out.push({ id: s.approval_id, reason: "flagged" });
  }
  return out;
}
