/**
 * T####### — approval dependency ordering helpers shared by approval_create,
 * task_request_promote and approval_resolve. Contract: approval_dependency_add
 * (migration (earlier migration)).
 */

// deno-lint-ignore no-explicit-any
type Sb = any;

export const AFTER_MAX = 50;

export const AFTER_SCHEMA = {
  after: {
    type: "array",
    items: { type: "string" },
    maxItems: AFTER_MAX,
    description:
      "Optional predecessors (approval uuids, task uuids, or task short_ids like T#######). " +
      "This card waits (hidden from default views, approve refused) until each is satisfied.",
  },
  after_require_merged: {
    type: "boolean",
    default: false,
    description: "For task predecessors: also require every primary/follow-up/fix PR merged.",
  },
} as const;

/** Validate the `after` arg. Returns null when absent; throws on a bad shape. */
export function parseAfter(args: Record<string, unknown>): string[] | null {
  const raw = args.after;
  if (raw == null) return null;
  if (!Array.isArray(raw)) throw new Error("after must be an array of strings");
  if (raw.length > AFTER_MAX) throw new Error(`after: max ${AFTER_MAX} predecessors`);
  const out: string[] = [];
  for (const el of raw) {
    if (typeof el !== "string" || !el.trim()) {
      throw new Error("after: every element must be a non-empty string");
    }
    out.push(el.trim());
  }
  return out.length ? out : null;
}

/**
 * Validate `after` BEFORE the card is inserted (T####### fix 4). Resolves every
 * element the way approval_dependency_add will and refuses a card that would
 * wait on one of its own tasks. Throws; nothing has been written yet, so there
 * is nothing to roll back (a wiki_task_proposed insert mints a backlog task in
 * a trigger — deleting the card afterwards would leave that task behind).
 */
export async function validateAfter(
  sb: Sb,
  after: string[],
  ownTaskIds: string[] | null = null,
): Promise<void> {
  const { error } = await sb.rpc("approval_dependency_validate", {
    p_after: after,
    p_own_task_ids: ownTaskIds && ownTaskIds.length ? ownTaskIds : null,
  });
  if (error) {
    throw new Error(`after: ${error.message ?? error} (no card was created)`);
  }
}

/** Remove the retired override request marker from caller-supplied metadata. */
export function stripOverrideKey(metadata: Record<string, unknown>): Record<string, unknown> {
  if (!("dependency_override" in metadata)) return metadata;
  const { dependency_override: _drop, ...rest } = metadata;
  return rest;
}

/** Fields `approval_list` drops in compact mode (they dominate the payload). */
export const APPROVAL_COMPACT_DROP = ["item_snapshot", "proposed_payload", "agent_irac"] as const;

type DepRow = {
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

/** T#######: hidden = waiting AND unranked. Falls back to "waiting" for rows
 * from a pre-T####### function (no queue_hidden column). */
function isHidden(s: DepRow, state: string): boolean {
  return typeof s.queue_hidden === "boolean" ? s.queue_hidden : state === "waiting";
}

/**
 * Stamp queue order onto approval rows and sort them the way Cockpit does:
 * pending cards first — visible cards by queue_rank (T#######: CoS ranking
 * is folded into queue_rank), then hidden (waiting AND unranked) by queue_rank — then decided rows in their incoming (newest-first) order.
 * `states` comes from public.approval_dependency_state, the one ordering
 * function /deck, /approvals and this tool share. Null states ⇒ rows unchanged.
 */
export function orderByQueue<T extends Record<string, unknown>>(
  rows: T[],
  states: DepRow[] | null | undefined,
): Array<T & { state?: string; queue_position?: number | null; waiting_on?: unknown[]; unblocks?: unknown[] }> {
  if (!states) return rows;
  const byId = new Map(states.map((s) => [s.approval_id, s] as const));
  const ids = (v: unknown): unknown[] =>
    Array.isArray(v) ? v.map((e) => (e && typeof e === "object" ? (e as { id?: unknown }).id ?? e : e)) : [];
  const stamped = rows.map((row, i) => {
    const s = row.status === "pending" ? byId.get(String(row.id)) : undefined;
    if (!s) return { row, i, group: row.status === "pending" ? 1 : 3, rank: Number.MAX_SAFE_INTEGER };
    const state = s.dep_state === "waiting" || s.dep_state === "flagged" ? s.dep_state : "ready";
    return {
      row: {
        ...row,
        state,
        queue_position: typeof s.queue_rank === "number" ? s.queue_rank : null,
        waiting_on: ids(s.waiting_on),
        waiting_on_detail: Array.isArray(s.waiting_on) ? s.waiting_on : [],
        unblocks: ids(s.unblocks),
        // T####### item 15: what approving this card sets in motion (same data Cockpit shows).
        kicks_off: Array.isArray(s.kicks_off) ? s.kicks_off : [],
        // T#######: CoS ranking + review state, same values Cockpit renders.
        priority_tier: s.priority_tier ?? null,
        priority_rank: s.priority_rank ?? null,
        rank_reason: s.rank_reason ?? null,
        ready_as_of: s.ready_as_of ?? null,
        ranked_by: s.ranked_by ?? null,
        review_as_of: s.review_as_of ?? null,
        new_since_review: s.new_since_review === true,
        not_yet_reviewed: !s.priority_tier,
      },
      i,
      group: isHidden(s, state) ? 2 : 1,
      rank: typeof s.queue_rank === "number" ? s.queue_rank : Number.MAX_SAFE_INTEGER,
    };
  });
  stamped.sort((a, b) => a.group - b.group || a.rank - b.rank || a.i - b.i);
  return stamped.map((x) => x.row) as Array<T & { state?: string }>;
}

/**
 * Write dependency edges for a freshly inserted approval. On RPC error the
 * inserted approval(s) in `rollbackIds` are deleted (service client) so no
 * unordered card is left behind, and the error is rethrown.
 */
export async function applyAfter(
  sb: Sb,
  serviceSb: Sb,
  approvalId: string,
  after: string[],
  opts: {
    requireMerged?: boolean;
    actor?: string | null;
    actorRuntimeId?: string | null;
    rollbackIds?: string[];
  } = {},
): Promise<{ added: unknown[]; skipped_existing: number }> {
  const { data, error } = await sb.rpc("approval_dependency_add", {
    p_approval_id: approvalId,
    p_after: after,
    p_require_predecessor_merged: opts.requireMerged === true,
    p_actor: opts.actor ?? "actor:mcp",
    p_actor_runtime_id: opts.actorRuntimeId ?? null,
  });
  if (error) {
    const ids = opts.rollbackIds?.length ? opts.rollbackIds : [approvalId];
    const { error: delErr } = await serviceSb.from("approvals").delete().in("id", ids);
    if (delErr) console.error("[mcp] approval after rollback delete", delErr.message);
    throw new Error(
      `approval dependency write failed (card removed, nothing left unordered): ${error.message ?? error}`,
    );
  }
  const d = (data ?? {}) as { added?: unknown[]; skipped_existing?: number };
  return { added: d.added ?? [], skipped_existing: d.skipped_existing ?? 0 };
}

/** Map a Postgres CB409 (approval waiting) error to a structured result, else null. */
export function mapWaitingError(
  error: { code?: string; message?: string; details?: string } | null | undefined,
): { ok: false; error: "waiting"; message: string; waiting_on: unknown[] } | null {
  if (!error || error.code !== "CB409") return null;
  let waiting: unknown[] = [];
  if (typeof error.details === "string") {
    try {
      const parsed = JSON.parse(error.details);
      if (Array.isArray(parsed)) waiting = parsed;
    } catch { /* details not JSON — leave empty */ }
  }
  return { ok: false, error: "waiting", message: String(error.message ?? "approval waiting"), waiting_on: waiting };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** T#######: task uuids a card references (metadata.task_ids[] + metadata.task_id). */
export function approvalTaskIdsFromMetadata(metadata: Record<string, unknown> | null | undefined): string[] {
  if (!metadata) return [];
  const raw: unknown[] = [];
  if (Array.isArray(metadata.task_ids)) raw.push(...metadata.task_ids);
  if (metadata.task_id != null) raw.push(metadata.task_id);
  return [...new Set(raw.map((v) => String(v ?? "").trim()).filter((v) => UUID_RE.test(v)))];
}

/**
 * T#######: the oldest PENDING card of `itemType` already tied to any of `taskIds`
 * (approval_task_links or metadata.task_ids), or null. approval_create returns it
 * instead of minting a duplicate card for the same task.
 */
export async function findPendingApprovalForTasks(
  sb: Sb,
  itemType: string,
  taskIds: string[],
): Promise<string | null> {
  if (!taskIds.length) return null;
  const candidates = new Set<string>();
  const { data: links, error: linkErr } = await sb
    .from("approval_task_links")
    .select("approval_id")
    .in("task_id", taskIds);
  if (linkErr) throw linkErr;
  for (const l of (links ?? []) as Array<{ approval_id: string }>) candidates.add(l.approval_id);
  const found: Array<{ id: string; created_at: string }> = [];
  if (candidates.size) {
    const { data, error } = await sb
      .from("approvals")
      .select("id, created_at")
      .eq("status", "pending")
      .eq("item_type", itemType)
      .in("id", [...candidates]);
    if (error) throw error;
    found.push(...((data ?? []) as typeof found));
  }
  for (const id of taskIds) {
    const { data, error } = await sb
      .from("approvals")
      .select("id, created_at")
      .eq("status", "pending")
      .eq("item_type", itemType)
      .filter("metadata->task_ids", "cs", JSON.stringify([id]))
      .limit(5);
    if (error) throw error;
    found.push(...((data ?? []) as typeof found));
  }
  if (!found.length) return null;
  found.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  return found[0].id;
}
