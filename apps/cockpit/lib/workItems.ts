/** Shared work-item types + helpers for Work Items page + Pending PRs expand. */

export type RepoBranch = { repo_full_name: string; branch: string };

export type WorkItem = {
  id: string;
  kind: string;
  ref: string;
  status: string;
  claimed_by: string | null;
  claimed_at: string | null;
  last_heartbeat_at: string | null;
  lease_ttl_minutes: number | null;
  run_id: string | null;
  gap_type: string | null;
  result: Record<string, unknown> | null;
  error: string | null;
  session_url: string | null;
  session_kind: string | null;
  branch: string | null;
  repo_branches: RepoBranch[] | null;
  created_at: string | null;
  updated_at: string | null;
  /** Present when the item points at a source-of-truth record (e.g.
   * source_kind='meeting_note', source_ref=activities.id). Not returned by
   * work_items_list today — only filled by the single-item /[id] route via a
   * targeted select on ops.work_items. Optional so existing list callers keep
   * working. */
  source_kind?: string | null;
  source_ref?: string | null;
  /** Display/reference only — e.g. "W#######". NEVER a foreign key; joins
   * still use `id`. May be absent on a stale payload. */
  short_id?: string | null;
  /** Desk of the task bound to this item (list route only; null if unbound). */
  project_id?: string | null;
  /** Runtime run id join key to chytr agent_logs.conversation_id.
   * Legacy DB column is chyt_id (same value). */
  runtime_run_id?: string | null;
  /** @deprecated prefer runtime_run_id — same value as legacy chyt_id column. */
  chyt_id?: string | null;
};

export function statusChipClass(status: string): string {
  switch (status) {
    case "running":
    case "done":
      return "chip-ok";
    case "claimed":
    case "pending":
      return "chip-warn";
    case "failed":
    case "timed_out":
    case "blocked":
      return "chip-crit";
    default:
      return "chip-off";
  }
}

export function timeAgo(iso: string | null): string {
  if (!iso) return "—";
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return "—";
  const secs = Math.round((Date.now() - then) / 1000);
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

/** A leased item is "live" if its last heartbeat is within the lease TTL. */
export function isLive(item: WorkItem): boolean {
  if (item.status !== "running" && item.status !== "claimed") return false;
  if (!item.last_heartbeat_at) return false;
  const ttlMs = (item.lease_ttl_minutes ?? 30) * 60_000;
  return Date.now() - new Date(item.last_heartbeat_at).getTime() < ttlMs;
}

export function prUrl(result: Record<string, unknown> | null): string | null {
  const u = result?.pr_url;
  return typeof u === "string" && u.length ? u : null;
}

export function itemBranches(item: WorkItem): RepoBranch[] {
  if (item.repo_branches && item.repo_branches.length) {
    return item.repo_branches;
  }
  if (item.branch) {
    return [{ repo_full_name: "", branch: item.branch }];
  }
  return [];
}

/**
 * Match a work item to a PR/branch via work_item_branches (repo, branch),
 * with legacy fallback on parent branch name only.
 */
export function matchesRepoBranch(
  item: WorkItem,
  repoFullName: string,
  branch: string,
): boolean {
  const children = item.repo_branches;
  if (children && children.length) {
    return children.some(
      (b) => b.repo_full_name === repoFullName && b.branch === branch,
    );
  }
  return item.branch === branch;
}

/** A work item as shown in the task drawer (T#######): the raw row plus the
 * drawer's derived flags. `current` = it is the task's `work_item_id`. */
export type TaskWorkItem = WorkItem & {
  current: boolean;
  live: boolean;
  /** Runtime name for `claimed_by` when it is a runtime uuid. */
  claimed_by_name: string | null;
  /** `ops.agent_runtimes.runtime` of `claimed_by` (claude_ccr / grok_bot / cursor_*) — drives the logo. */
  claimed_by_runtime?: string | null;
  /** T####### — from public.task_work_items (optional: a pre-migration env omits it). */
  role?: WorkItemRole;
  /** Pending / claimed / running — a Message goes to this work item; else to the task. */
  open?: boolean;
  /** Last write once the item left pending/claimed/running. */
  ended_at?: string | null;
  /** The task this item belongs to (the task itself or one of its escalation subtasks). */
  task_id?: string | null;
  task_short_id?: string | null;
  via_escalation?: boolean;
  /** Bound PRs (ops.work_item_prs) with their cached GitHub state. */
  pr_states?: WorkItemPrState[];
};

/** T####### role label. Same mapping as SQL public.work_item_role and the MCP
 * supabase/functions/mcp/taskWorkItems.ts workItemRole (a test keeps all three in step). */
export type WorkItemRole = "build" | "qa" | "review" | "escalation" | "message" | string;

export function workItemRole(kind: string | null | undefined, taskType?: string | null): WorkItemRole {
  const k = kind ?? "";
  if (k === "task" || k === "task-fix" || k === "build") {
    return taskType === "escalation" ? "escalation" : "build";
  }
  if (k === "task-qa" || k === "task-verify") return "qa";
  if (k === "task-review") return "review";
  if (k === "cos-escalation") return "escalation";
  if (k === "task-message") return "message";
  return k || "unknown";
}

export function workItemRoleLabel(role: WorkItemRole | null | undefined): string {
  switch (role) {
    case "build":
      return "Build";
    case "qa":
      return "QA";
    case "review":
      return "Review";
    case "escalation":
      return "Escalation";
    case "message":
      return "Message";
    default:
      return role ? String(role) : "—";
  }
}

const OPEN_STATUSES = new Set(["pending", "claimed", "running"]);

/** A work item a message can still reach directly (else the message goes to the task). */
export function workItemIsOpen(item: { status: string; open?: boolean }): boolean {
  return typeof item.open === "boolean" ? item.open : OPEN_STATUSES.has(item.status);
}

/** Where "Message agent" sends: the open work item itself, else its task. */
export function messageTarget(
  item: { id: string; status: string; open?: boolean; task_id?: string | null },
  fallbackTaskId: string,
): { target_type: "work_item" | "task"; target: string } {
  if (workItemIsOpen(item)) return { target_type: "work_item", target: item.id };
  return { target_type: "task", target: item.task_id || fallbackTaskId };
}

export type WorkItemPrState = {
  repo: string | null;
  number: number | null;
  url: string | null;
  role: string | null;
  branch: string | null;
  /** github_pull_requests.state: open | closed | merged | unknown (not cached). */
  state: string;
  draft: boolean;
};

export type CiState = "passing" | "failing" | "pending" | "none";

const CI_BAD = new Set(["failure", "cancelled", "timed_out", "action_required", "startup_failure", "stale"]);

/** Collapse check runs (task-close-gate `context` prs[].checks) into one CI state. */
export function ciState(
  checks: Array<{ status: string; conclusion: string | null }> | null | undefined,
): CiState {
  const list = checks ?? [];
  if (list.length === 0) return "none";
  if (list.some((c) => c.status === "completed" && c.conclusion && CI_BAD.has(c.conclusion))) {
    return "failing";
  }
  if (list.some((c) => c.status !== "completed")) return "pending";
  return "passing";
}

export function prKey(repo: string | null | undefined, n: number | null | undefined): string {
  return `${String(repo ?? "").toLowerCase()}#${n ?? ""}`;
}

export type WorkItemPr = {
  repo: string | null;
  pr_number: number | null;
  pr_url: string;
  role: string | null;
  branch: string | null;
};

/** PRs a work item reported at clock-out: `result.prs[]` plus the back-compat
 * `result.pr_url` alias, de-duplicated by url. */
export function workItemPrs(item: Pick<WorkItem, "result">): WorkItemPr[] {
  const out: WorkItemPr[] = [];
  const seen = new Set<string>();
  const res = item.result && typeof item.result === "object" ? item.result : null;
  if (!res) return out;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const prs = Array.isArray(res.prs) ? res.prs : [];
  for (const raw of prs) {
    if (!raw || typeof raw !== "object") continue;
    const p = raw as Record<string, unknown>;
    const url = str(p.pr_url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const n = Number(p.pr_number);
    out.push({
      repo: str(p.repo) ?? str(p.repo_full_name),
      pr_number: Number.isFinite(n) && n > 0 ? n : null,
      pr_url: url,
      role: str(p.role),
      branch: str(p.branch),
    });
  }
  const alias = str(res.pr_url);
  if (alias && !seen.has(alias)) {
    out.push({ repo: null, pr_number: null, pr_url: alias, role: "primary", branch: null });
  }
  return out;
}
