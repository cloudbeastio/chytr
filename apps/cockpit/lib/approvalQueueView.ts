/**
 * T####### follow-up — pure view helpers for the approval queue.
 *
 * No path-alias imports on purpose: tests import this file directly under
 * node's type stripping (same convention as approvalDeps.ts).
 */

type QueueRow = {
  id: string;
  item_type?: string | null;
  dep_state?: string;
  queue_rank?: number;
  /** T#######: waiting AND unranked — the only cards the default queue hides. */
  queue_hidden?: boolean;
};

/**
 * T#######: a card leaves the default queue only when it is waiting on
 * predecessors AND CoS has not ranked it (ranked waiting cards stay, locked).
 * Without `queue_hidden` (pre-T####### server) this is the old "waiting" test.
 */
export function isQueueHidden(r: { dep_state?: string; queue_hidden?: boolean }): boolean {
  return typeof r.queue_hidden === "boolean" ? r.queue_hidden : r.dep_state === "waiting";
}

const isWaiting = isQueueHidden;

/**
 * Re-apply the dependency order and renumber `queue_rank` so labels read
 * 1..N in display order (visible first, then hidden = waiting AND unranked
 * (T#######), each group numbered
 * on its own). Stable: rows without a rank keep their incoming order and
 * sort after ranked rows of the same group. Returns new row objects.
 */
export function renumberQueue<T extends QueueRow>(rows: T[]): T[] {
  const hasAny = rows.some((r) => typeof r.queue_rank === "number");
  const sorted = rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const aw = isWaiting(a.r) ? 1 : 0;
      const bw = isWaiting(b.r) ? 1 : 0;
      if (aw !== bw) return aw - bw;
      if (hasAny) {
        const ar = a.r.queue_rank ?? Number.MAX_SAFE_INTEGER;
        const br = b.r.queue_rank ?? Number.MAX_SAFE_INTEGER;
        if (ar !== br) return ar - br;
      }
      return a.i - b.i;
    })
    .map((x) => x.r);
  if (!hasAny) return sorted;
  let ready = 0;
  let waiting = 0;
  return sorted.map((r) => ({
    ...r,
    queue_rank: isWaiting(r) ? ++waiting : ++ready,
  }));
}

// ---------------------------------------------------------------------------
// T####### — CoS ranking labels (pure; rendered by ApprovalDepInfo.tsx).
// ---------------------------------------------------------------------------

export type PriorityTier = "do_now" | "today" | "backlog" | "hold";

const TIER_LABELS: Record<PriorityTier, string> = {
  do_now: "Do now",
  today: "Today",
  backlog: "Backlog",
  hold: "Hold",
};

export function tierLabel(tier: string | null | undefined): string | null {
  return tier && tier in TIER_LABELS ? TIER_LABELS[tier as PriorityTier] : null;
}

type RankRow = {
  priority_tier?: string | null;
  review_as_of?: string | null;
  new_since_review?: boolean | null;
  ready_as_of?: string | null;
  ranked_by?: string | null;
};

/**
 * Review flag for one card: `new_since_review` (created after the latest
 * ranking), `not_yet_reviewed` (unranked while a review exists), or null
 * (ranked, or no review has ever happened — then nothing is flagged).
 */
export function reviewFlag(r: RankRow): "new_since_review" | "not_yet_reviewed" | null {
  if (r.priority_tier) return null;
  if (!r.review_as_of) return null;
  return r.new_since_review ? "new_since_review" : "not_yet_reviewed";
}

/** Latest review across the rows (as-of + who ranked it), or null when unranked. */
export function rankedHeader(rows: RankRow[]): { asOf: string; rankedBy: string | null } | null {
  let asOf: string | null = null;
  for (const r of rows) {
    const v = r.review_as_of || null;
    if (v && (!asOf || Date.parse(v) > Date.parse(asOf))) asOf = v;
  }
  if (!asOf) return null;
  const by = rows.find((r) => r.priority_tier && r.ready_as_of && Date.parse(r.ready_as_of) === Date.parse(asOf!));
  return { asOf, rankedBy: by?.ranked_by ?? null };
}

/** "Dec 9, 6:30 AM PT" — the review date in the operator's timezone. */
export function formatAsOfPT(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return (
    d.toLocaleString("en-US", {
      timeZone: "America/Los_Angeles",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }) + " PT"
  );
}

/** Rows shown for a Waiting on/off selection (Waiting is a FILTER, not a mode). */
export function selectQueue<T extends QueueRow>(rows: T[], waitingOn: boolean): T[] {
  return waitingOn ? rows.filter(isWaiting) : rows.filter((r) => !isWaiting(r));
}

/** Per-type counts for the current Waiting selection, biggest first. */
export function typeCountsFor<T extends QueueRow>(
  rows: T[],
  waitingOn: boolean,
): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const r of selectQueue(rows, waitingOn)) {
    const t = r.item_type || "unknown";
    counts.set(t, (counts.get(t) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/**
 * The tab set is stable across Waiting on/off: every type present in either
 * view appears in both (count 0 when absent from the current selection).
 */
export function stableTypeTabs<T extends QueueRow>(
  rows: T[],
  waitingOn: boolean,
): Array<[string, number]> {
  const current = new Map(typeCountsFor(rows, waitingOn));
  const other = typeCountsFor(rows, !waitingOn);
  const out = [...current.entries()];
  for (const [t] of other) if (!current.has(t)) out.push([t, 0]);
  return out.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** Rows for a type tab + Waiting selection ("all" = every type). */
export function filterQueue<T extends QueueRow>(
  rows: T[],
  waitingOn: boolean,
  typeTab: string,
): T[] {
  const sel = selectQueue(rows, waitingOn);
  return typeTab === "all" ? sel : sel.filter((r) => r.item_type === typeTab);
}

/** Label for a waiting_on reason; cancelled/rejected are the flagged causes. */
export function reasonLabel(reason: string | undefined | null): string {
  if (reason === "cancelled") return "cancelled";
  if (reason === "rejected") return "rejected";
  return reason || "";
}

export function isFlaggedReason(reason: string | undefined | null): boolean {
  return reason === "cancelled" || reason === "rejected";
}

/** "Predecessor rejected" / "cancelled" / "rejected or cancelled" warning head. */
export function flaggedWarning(
  waitingOn: Array<{ reason?: string }> | undefined | null,
): string {
  const rs = new Set((waitingOn ?? []).map((w) => w.reason));
  const rej = rs.has("rejected");
  const can = rs.has("cancelled");
  if (rej && can) return "Predecessor rejected or cancelled";
  if (can) return "Predecessor cancelled";
  return "Predecessor rejected";
}

/** One label with its reason suffix, e.g. "T####### title (cancelled)". */
export function depLabelWithReason(w: {
  label?: string;
  id?: string;
  reason?: string;
}): string {
  const base = w.label || w.id || "?";
  return isFlaggedReason(w.reason) ? `${base} (${reasonLabel(w.reason)})` : base;
}

/**
 * T####### — the Inbox badge count: pending cards in the default /approvals
 * queue (Waiting off), i.e. everything except waiting-and-unranked cards.
 * Same rows (`GET /cockpit/api/approvals`) and same filter as the queue, so
 * the badge can never disagree with what /approvals shows as ready.
 */
export function readyCount(rows: Array<{ dep_state?: string; queue_hidden?: boolean }>): number {
  let n = 0;
  for (const r of rows) if (!isWaiting(r)) n++;
  return n;
}
