import type { SupabaseClient } from "@supabase/supabase-js";

type Sb = SupabaseClient;

/** Dependency state for pending approvals; null when the rpc is missing or
 * errors. Inlined (not imported from "@/lib/cbmain") so node tests can import
 * this file without the path alias. */
async function fetchApprovalDependencyState(
  sb: Sb,
  ids: string[] | null,
): Promise<Array<{ approval_id: string; dep_state?: string | null }> | null> {
  try {
    const { data, error } = await sb.rpc("approval_dependency_state", {
      p_approval_ids: ids,
    });
    if (error) return null;
    return (data ?? []) as Array<{ approval_id: string; dep_state?: string | null }>;
  } catch {
    return null;
  }
}

/** One approval joined to the task that backs it and that task's desk. */
export type DeskApproval = {
  id: string;
  item_type: string;
  status: string;
  title: string | null;
  summary: string | null;
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
  decision_notes: string | null;
  /** T#######: options / origin for cockpit_question cards. */
  metadata?: Record<string, unknown> | null;
  item_snapshot?: Record<string, unknown> | null;
  task_id: string | null;
  task_short_id: string | null;
  task_title: string | null;
  project_id: string | null;
  desk_name: string | null;
  /** T#######: set on pending rows when the dependency state is available. */
  dep_state?: "ready" | "waiting" | "flagged";
};

export type DeskApprovalGroup = {
  project_id: string | null;
  desk_name: string;
  /** Open = pending and NOT waiting (flagged still counts as open). */
  open_count: number;
  /** Pending cards held on unmet predecessors (T#######). */
  waiting_count?: number;
  resolved_count: number;
  approvals: DeskApproval[];
};

const APPROVAL_COLS =
  "id, item_type, status, title, summary, created_at, decided_at, decided_by, decision_notes, metadata, item_snapshot";
const CHUNK = 150;

function errMsg(e: { message?: string } | null, fallback: string): string {
  return e?.message || fallback;
}

function chunks<T>(xs: T[], n = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

const PAGE = 1000; // PostgREST max_rows — a bare .limit(n>1000) is silently capped

/** Reads every row of a query by paging with .range; stable order required. */
async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<{
    data: unknown[] | null;
    error: { message?: string } | null;
  }>,
  what: string,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(errMsg(error, what));
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

type LinkRow = { approval_id: string; task_id: string };
type ApprovalRow = Omit<
  DeskApproval,
  "task_id" | "task_short_id" | "task_title" | "project_id" | "desk_name"
>;
type TaskRow = {
  id: string;
  short_id: string | null;
  title: string | null;
  project_id: string | null;
};

async function loadApprovals(
  sb: Sb,
  ids: string[],
  openOnly: boolean,
): Promise<ApprovalRow[]> {
  const rows: ApprovalRow[] = [];
  for (const part of chunks(ids)) {
    let q = sb.from("approvals").select(APPROVAL_COLS).in("id", part);
    if (openOnly) q = q.eq("status", "pending");
    const { data, error } = await q;
    if (error) throw new Error(errMsg(error, "approvals lookup failed"));
    rows.push(...((data ?? []) as ApprovalRow[]));
  }
  return rows;
}

async function loadTasks(sb: Sb, ids: string[]): Promise<Map<string, TaskRow>> {
  const byId = new Map<string, TaskRow>();
  for (const part of chunks(ids)) {
    const { data, error } = await sb
      .from("tasks")
      .select("id, short_id, title, project_id")
      .in("id", part);
    if (error) throw new Error(errMsg(error, "tasks lookup failed"));
    for (const t of (data ?? []) as TaskRow[]) byId.set(t.id, t);
  }
  return byId;
}

/** Newest first; id as a stable tiebreak. */
function newestFirst(a: DeskApproval, b: DeskApproval): number {
  const d = Date.parse(b.created_at) - Date.parse(a.created_at);
  return d !== 0 && !Number.isNaN(d) ? d : a.id.localeCompare(b.id);
}

/**
 * Every approval linked to one task — any type, any status — newest first
 * (task drawer, T#######). Session client only: RLS (creator/admin rules,
 * 20261010161900) decides which rows the caller can see.
 */
export async function listApprovalsForTask(
  sb: Sb,
  taskId: string,
): Promise<DeskApproval[]> {
  const { data: links, error } = await sb
    .from("approval_task_links")
    .select("approval_id, task_id")
    .eq("task_id", taskId);
  if (error) throw new Error(errMsg(error, "approval_task_links lookup failed"));
  const ids = [...new Set(((links ?? []) as LinkRow[]).map((l) => l.approval_id))];
  if (!ids.length) return [];
  const [approvals, tasks] = await Promise.all([
    loadApprovals(sb, ids, false),
    loadTasks(sb, [taskId]),
  ]);
  const task = tasks.get(taskId) ?? null;
  return approvals
    .map((a) => ({
      ...a,
      task_id: taskId,
      task_short_id: task?.short_id ?? null,
      task_title: task?.title ?? null,
      project_id: task?.project_id ?? null,
      desk_name: null,
    }))
    .sort(newestFirst);
}

/** Unique pending ids across groups. The tile and the card both use this set. */
export function openApprovalIds(groups: DeskApprovalGroup[]): Set<string> {
  const ids = new Set<string>();
  for (const g of groups) {
    for (const a of g.approvals) {
      if (a.status === "pending" && a.dep_state !== "waiting") ids.add(a.id);
    }
  }
  return ids;
}

export function openApprovalCount(groups: DeskApprovalGroup[]): number {
  return openApprovalIds(groups).size;
}

function syncOpenCounts(groups: DeskApprovalGroup[]): DeskApprovalGroup[] {
  for (const g of groups) {
    const ids = new Set<string>();
    const waiting = new Set<string>();
    for (const a of g.approvals) {
      if (a.status !== "pending") continue;
      if (a.dep_state === "waiting") waiting.add(a.id);
      else ids.add(a.id);
    }
    g.open_count = ids.size;
    g.waiting_count = waiting.size;
  }
  return groups;
}

/** Stamp dep_state on pending rows; waiting cards leave the open list/count
 * unless `includeWaiting`. Unavailable dependency state ⇒ unchanged behaviour. */
async function applyWaiting(
  sb: Sb,
  groups: DeskApprovalGroup[],
  includeWaiting: boolean,
): Promise<DeskApprovalGroup[]> {
  const pending = [
    ...new Set(
      groups.flatMap((g) =>
        g.approvals.filter((a) => a.status === "pending").map((a) => a.id),
      ),
    ),
  ];
  if (!pending.length) return syncOpenCounts(groups);
  const states = await fetchApprovalDependencyState(sb, pending);
  if (states) {
    const by = new Map(states.map((st) => [st.approval_id, st.dep_state] as const));
    for (const g of groups) {
      for (const a of g.approvals) {
        if (a.status !== "pending") continue;
        const st = by.get(a.id);
        if (st === "waiting" || st === "flagged") a.dep_state = st;
        else if (st) a.dep_state = "ready";
      }
    }
  }
  syncOpenCounts(groups);
  if (!includeWaiting) {
    for (const g of groups) {
      g.approvals = g.approvals.filter(
        (a) => !(a.status === "pending" && a.dep_state === "waiting"),
      );
    }
  }
  groups.sort(
    (a, b) => b.open_count - a.open_count || a.desk_name.localeCompare(b.desk_name),
  );
  return groups;
}

/** Unique waiting ids across groups (needs dep_state stamped). */
export function waitingApprovalCount(groups: DeskApprovalGroup[]): number {
  return groups.reduce((n, g) => n + (g.waiting_count ?? 0), 0);
}

/**
 * Overwrites a security-definer pending total with the session-scoped groups
 * from `listApprovalsByDesk`, so the tile and the card cannot disagree.
 */
export function applyDeskApprovals<T extends { needs_attention: { pending_approvals: number } }>(
  payload: T,
  groups: DeskApprovalGroup[],
): T & { approvals_by_desk: DeskApprovalGroup[]; approvals_waiting: number } {
  return {
    ...payload,
    approvals_waiting: waitingApprovalCount(groups),
    needs_attention: {
      ...payload.needs_attention,
      pending_approvals: openApprovalCount(groups),
    },
    approvals_by_desk: groups,
  };
}

/** Query failed. Callers must show this error instead of a zero pending count. */
export function dashApprovalsFailed<
  T extends {
    needs_attention: { pending_approvals: number };
    approvals_query_error?: string | null;
  },
>(payload: T, message: string): T & {
  approvals_by_desk: DeskApprovalGroup[];
  approvals_waiting: number;
  approvals_query_error: string;
} {
  return {
    ...applyDeskApprovals(payload, []),
    approvals_query_error: message,
  };
}

/**
 * Approvals grouped by the desk (project) of each approval's backing task.
 * `open_count` / `resolved_count` cover every approval the caller can see.
 * `approvals` carries only open ones unless `includeResolved`.
 * An approval linked to several tasks appears once, under its first-linked
 * task's desk. Pending approvals with no visible task link land under "No desk"
 * on the all-desks path, so the open total matches a session `status=pending`
 * read. `projectId` narrows to one desk and does not add unlinked rows.
 */
export async function listApprovalsByDesk(
  sb: Sb,
  opts: {
    includeResolved?: boolean;
    projectId?: string | null;
    /** Keep waiting cards in `approvals` (counts still exclude them). */
    includeWaiting?: boolean;
  } = {},
): Promise<DeskApprovalGroup[]> {
  const includeWaiting = !!opts.includeWaiting;
  if (opts.projectId) {
    const deskTasks = await fetchAll<{ id: string }>(
      (a, b) =>
        sb
          .from("tasks")
          .select("id")
          .eq("project_id", opts.projectId!)
          .order("id")
          .range(a, b),
      "desk tasks lookup failed",
    );
    const tids = deskTasks.map((t) => t.id);
    if (!tids.length) return [];
    const links: LinkRow[] = [];
    for (const part of chunks(tids)) {
      links.push(
        ...(await fetchAll<LinkRow>(
          (a, b) =>
            sb
              .from("approval_task_links")
              .select("approval_id, task_id")
              .in("task_id", part)
              .order("approval_id")
              .order("task_id")
              .range(a, b),
          "approval_task_links lookup failed",
        )),
      );
    }
    links.sort(linkOrder);
    return applyWaiting(sb, await group(sb, links, opts), includeWaiting);
  }
  const links = await fetchAll<LinkRow>(
    (a, b) =>
      sb
        .from("approval_task_links")
        .select("approval_id, task_id")
        .order("approval_id")
        .order("task_id")
        .range(a, b),
    "approval_task_links lookup failed",
  );
  const groups = await group(sb, links, opts);
  return applyWaiting(sb, await attachUnlinkedPending(sb, groups), includeWaiting);
}

/** Pending rows the session can see that did not land on a desk above. */
async function attachUnlinkedPending(
  sb: Sb,
  groups: DeskApprovalGroup[],
): Promise<DeskApprovalGroup[]> {
  const pending = await fetchAll<ApprovalRow>(
    (a, b) =>
      sb
        .from("approvals")
        .select(APPROVAL_COLS)
        .eq("status", "pending")
        .order("id")
        .range(a, b),
    "pending approvals lookup failed",
  );
  const placed = new Set<string>();
  for (const g of groups) for (const a of g.approvals) placed.add(a.id);
  const missing = pending.filter((a) => !placed.has(a.id));
  if (!missing.length) return groups;
  let none = groups.find((g) => g.project_id == null);
  if (!none) {
    none = {
      project_id: null,
      desk_name: "No desk",
      open_count: 0,
      resolved_count: 0,
      approvals: [],
    };
    groups.push(none);
  }
  for (const a of missing) {
    none.open_count += 1;
    none.approvals.push({
      ...a,
      task_id: null,
      task_short_id: null,
      task_title: null,
      project_id: null,
      desk_name: none.desk_name,
    });
  }
  none.approvals.sort(newestFirst);
  groups.sort(
    (a, b) => b.open_count - a.open_count || a.desk_name.localeCompare(b.desk_name),
  );
  return groups;
}

/** Same order both paths use, so "first-linked task's desk" is identical. */
function linkOrder(a: LinkRow, b: LinkRow): number {
  return a.approval_id.localeCompare(b.approval_id) || a.task_id.localeCompare(b.task_id);
}

async function group(
  sb: Sb,
  links: LinkRow[],
  opts: { includeResolved?: boolean; projectId?: string | null },
): Promise<DeskApprovalGroup[]> {
  if (!links.length) return [];
  const approvalIds = [...new Set(links.map((l) => l.approval_id))];
  const taskIds = [...new Set(links.map((l) => l.task_id))];
  const [approvals, tasks] = await Promise.all([
    loadApprovals(sb, approvalIds, false),
    loadTasks(sb, taskIds),
  ]);
  const projectIds = [
    ...new Set(
      [...tasks.values()].map((t) => t.project_id).filter((p): p is string => !!p),
    ),
  ];
  const deskName = new Map<string, string>();
  for (const part of chunks(projectIds)) {
    const { data, error } = await sb.from("projects").select("id, name").in("id", part);
    if (error) throw new Error(errMsg(error, "projects lookup failed"));
    for (const p of (data ?? []) as { id: string; name: string | null }[]) {
      deskName.set(p.id, p.name || p.id);
    }
  }
  const aById = new Map(approvals.map((a) => [a.id, a]));
  const seen = new Set<string>();
  const groups = new Map<string, DeskApprovalGroup>();
  for (const l of links) {
    if (seen.has(l.approval_id)) continue;
    const a = aById.get(l.approval_id);
    const t = tasks.get(l.task_id);
    if (!a || !t) continue; // hidden by RLS
    if (opts.projectId && t.project_id !== opts.projectId) continue;
    seen.add(l.approval_id);
    const key = t.project_id ?? "none";
    let g = groups.get(key);
    if (!g) {
      g = {
        project_id: t.project_id,
        desk_name: t.project_id ? (deskName.get(t.project_id) ?? t.project_id) : "No desk",
        open_count: 0,
        resolved_count: 0,
        approvals: [],
      };
      groups.set(key, g);
    }
    const open = a.status === "pending";
    if (open) g.open_count += 1;
    else g.resolved_count += 1;
    if (open || opts.includeResolved) {
      g.approvals.push({
        ...a,
        task_id: t.id,
        task_short_id: t.short_id,
        task_title: t.title,
        project_id: t.project_id,
        desk_name: g.desk_name,
      });
    }
  }
  const out = [...groups.values()];
  for (const g of out) g.approvals.sort(newestFirst);
  out.sort(
    (a, b) =>
      b.open_count - a.open_count || a.desk_name.localeCompare(b.desk_name),
  );
  return out;
}
