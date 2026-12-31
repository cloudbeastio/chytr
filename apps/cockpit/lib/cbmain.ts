/**
 * Typed seam over cb-main RPCs. Cockpit Next + (later) chytr share this contract.
 * Uses the caller's Supabase session JWT — not a PAT.
 */
import type { GoogleSyncStatus, XPostsStatus } from "@/lib/integrations/providerCatalog";
import type { SupabaseClient } from "@supabase/supabase-js";
import { approvalDashBucket, type DashApprovalStatus } from "@/lib/approvalDashStatus";
import { enrichApprovalRelated } from "@/lib/approvalRelated";
import { approvalOptions, optionApproveViolation } from "@/lib/approvalOptions";
import {
  closeAckPrSets,
  prStateKey,
  type PrState,
  type TaskPrBinding,
} from "@/lib/closeAckPrs";
import type { Approval, Comment, Task } from "@/lib/types";
import {
  applyDependencyState,
  isWaitingError,
  parseWaitingDetail,
  sortByDependencyOrder,
  type DepRefLite,
  type DepStateRow,
} from "@/lib/approvalDeps";

type Sb = SupabaseClient;

function errMsg(error: { message?: string } | null, fallback: string): string {
  return error?.message || fallback;
}

/** Approve refused by the dependency guard (SQLSTATE CB409) — T#######. */
export class ApprovalWaitingError extends Error {
  waitingOn: DepRefLite[];
  constructor(message: string, waitingOn: DepRefLite[] = []) {
    super(message);
    this.name = "ApprovalWaitingError";
    this.waitingOn = waitingOn;
  }
}

function waitingErrorFrom(
  error: { code?: string; message?: string; details?: string } | null,
): ApprovalWaitingError | null {
  if (!isWaitingError(error)) return null;
  return new ApprovalWaitingError(
    error?.message || "approval waiting on predecessors",
    parseWaitingDetail(error?.details),
  );
}

/** Dependency state for pending approvals; `null` when the rpc is missing or
 * errors (callers degrade to "ready, original order"). */
export async function fetchApprovalDependencyState(
  sb: Sb,
  ids: string[] | null = null,
): Promise<DepStateRow[] | null> {
  try {
    const { data, error } = await sb.rpc("approval_dependency_state", {
      p_approval_ids: ids,
    });
    if (error) {
      console.error("approval_dependency_state:", error.message);
      return null;
    }
    return (data ?? []) as DepStateRow[];
  } catch (e) {
    console.error(
      "approval_dependency_state:",
      e instanceof Error ? e.message : e,
    );
    return null;
  }
}

export async function listTasks(
  sb: Sb,
  opts: {
    domain?: string | null;
    status?: string | null;
    assigneeType?: string | null;
    assigneeId?: string | null;
    projectId?: string | null;
    /** Real account uuid — task's project.account_id must match. */
    accountId?: string | null;
    /** Board's "Internal" sentinel: project has no account_id,
     * or classification = 'internal'. Mutually exclusive with accountId. */
    internalOnly?: boolean;
    limit?: number;
    /** Include rows whose hidden_until is still in the future (default false —
     * hidden rows are excluded from the default board window). */
    includeHidden?: boolean;
    /** Exclude status='backlog' rows entirely — the default board window loads
     * the backlog column on demand instead (T#######). */
    excludeBacklog?: boolean;
    /** LIMIT/OFFSET pagination — the backlog-page fetch pages through the
     * backlog independent of the default window. */
    offset?: number;
  } = {},
): Promise<Task[]> {
  const { data, error } = await sb.rpc("task_list", {
    p_domain: opts.domain ?? null,
    p_status: opts.status ?? null,
    p_assignee_type: opts.assigneeType ?? null,
    p_assignee_id: opts.assigneeId ?? null,
    p_project_id: opts.projectId ?? null,
    p_account_id: opts.accountId ?? null,
    p_internal_only: Boolean(opts.internalOnly),
    p_limit: opts.limit ?? 200,
    p_include_hidden: Boolean(opts.includeHidden),
    p_exclude_backlog: Boolean(opts.excludeBacklog),
    p_offset: opts.offset ?? 0,
  });
  if (error) throw new Error(errMsg(error, "task_list failed"));
  return (data ?? []) as Task[];
}

/** Cheap count of backlog rows matching the same filter shape as listTasks
 * (minus status/limit/excludeBacklog/offset, irrelevant to a backlog-only
 * count) — powers the collapsed Backlog column badge (T#######). */
export async function getBacklogCount(
  sb: Sb,
  opts: {
    domain?: string | null;
    assigneeType?: string | null;
    assigneeId?: string | null;
    projectId?: string | null;
    accountId?: string | null;
    internalOnly?: boolean;
    includeHidden?: boolean;
  } = {},
): Promise<number> {
  const { data, error } = await sb.rpc("task_backlog_count", {
    p_domain: opts.domain ?? null,
    p_assignee_type: opts.assigneeType ?? null,
    p_assignee_id: opts.assigneeId ?? null,
    p_project_id: opts.projectId ?? null,
    p_account_id: opts.accountId ?? null,
    p_internal_only: Boolean(opts.internalOnly),
    p_include_hidden: Boolean(opts.includeHidden),
  });
  if (error) throw new Error(errMsg(error, "task_backlog_count failed"));
  return Number(data ?? 0);
}

export async function createTask(
  sb: Sb,
  input: {
    title: string;
    description?: string;
    assigneeType: "user" | "agent_runtime";
    assigneeId: string;
    domain?: string;
    /** cb-main projects.id. task_create has always accepted p_project_id; this
     * route just never passed it, so every Cockpit-created task landed on the
     * owner-default project. The agent "new run" form needs it because the
     * project is what carries `dispatch_mode` (instant vs drain) — i.e. whether
     * the run fires on the click or waits for the runtime's next wake. */
    projectId?: string | null;
    humanApprovalToClose?: boolean;
    priority?: number;
    tagSlugs?: string[];
    links?: { link_type: string; link_id: string }[];
    /** Noon-UTC ISO. task_create has no due arg — set after mint. */
    dueDate?: string | null;
  },
): Promise<Task> {
  const { data, error } = await sb.rpc("task_create", {
    p_title: input.title,
    p_assignee_type: input.assigneeType,
    p_assignee_id: input.assigneeId,
    p_domain: input.domain ?? "shared",
    p_description: input.description ?? null,
    p_project_id: input.projectId ?? null,
    p_human_approval_to_close: Boolean(input.humanApprovalToClose),
    p_priority: input.priority ?? 3,
    p_tag_slugs: input.tagSlugs ?? null,
    p_links: input.links ?? null,
  });
  if (error) throw new Error(errMsg(error, "task_create failed"));
  const created = data as Task;
  if (!input.dueDate) return created;
  const { data: updated, error: dueErr } = await sb
    .from("tasks")
    .update({ due_date: input.dueDate })
    .eq("id", created.id)
    .select("*")
    .limit(1)
    .maybeSingle<Task>();
  if (dueErr) throw new Error(errMsg(dueErr, "task due_date write failed"));
  return (updated ?? created) as Task;
}

/** the operator instant task on an agent desk — INSERT status=todo in one write.
 * MCP task_create stays backlog-only. */
export async function createInstantTask(
  sb: Sb,
  input: { runtimeId: string; title: string; description?: string },
): Promise<Task> {
  const { data, error } = await sb.rpc("task_create_run", {
    p_runtime_id: input.runtimeId,
    p_title: input.title,
    p_description: input.description ?? null,
  });
  if (error) throw new Error(errMsg(error, "task_create_run failed"));
  return data as Task;
}

/** the operator drag backlog→todo: open promote approval then immediately approve (trigger moves board). */
export async function promoteTasksAsJoe(
  sb: Sb,
  taskIds: string[],
  domain = "shared",
  note = "Promoted via Cockpit board",
): Promise<{ approvalId: string }> {
  const { data: approval, error } = await sb.rpc("task_request_promote", {
    p_task_ids: taskIds,
    p_note: note,
    p_domain: domain,
    p_requested_by: "owner:cockpit-next",
  });
  if (error) throw new Error(errMsg(error, "task_request_promote failed"));
  const id = (approval as { id: string }).id;
  const { error: upErr } = await sb
    .from("approvals")
    .update({
      status: "approved",
      decided_at: new Date().toISOString(),
      decision_notes: note,
    })
    .eq("id", id);
  if (upErr) throw new Error(errMsg(upErr, "approve promote failed"));
  return { approvalId: id };
}

export async function completeTask(sb: Sb, taskId: string): Promise<Task> {
  const { data, error } = await sb.rpc("task_complete", {
    p_task_id: taskId,
    p_actor: "owner:cockpit-next",
  });
  if (error) throw new Error(errMsg(error, "task_complete failed"));
  return data as Task;
}

/**
 * Direct, ungated CAS to 'cancelled' from any of backlog|todo|doing|review|
 * stuck (T#######). Never touches todo, so trg_tasks_dispatch_on_todo never
 * fires. Auto-rejects any pending task_close_ack/task_promote already on the
 * task (RPC-side) so cancelling never leaves a stale approval behind.
 */
export async function cancelTask(
  sb: Sb,
  taskId: string,
  reason?: string,
): Promise<Task> {
  const { data, error } = await sb.rpc("task_cancel", {
    p_task_id: taskId,
    p_reason: reason?.trim() || null,
    p_actor: "owner:cockpit-next",
  });
  if (error) throw new Error(errMsg(error, "task_cancel failed"));
  return data as Task;
}

/** CAS todo→doing — the operator progress from Cockpit (agents still use task_claim). */
export async function startTask(sb: Sb, taskId: string): Promise<Task> {
  const { data, error } = await sb.rpc("task_start", {
    p_task_id: taskId,
    p_actor: "owner:cockpit-next",
  });
  if (error) throw new Error(errMsg(error, "task_start failed"));
  return data as Task;
}

export type TaskResumeResult = {
  resumed: string[];
  refused: Array<{
    task_id: string;
    reason: string;
    status?: string;
    unmet?: number;
    blocked_by?: string[];
  }>;
};

/** CAS todo→backlog — defer when due date / priority slips. */
export async function demoteTask(
  sb: Sb,
  taskId: string,
  note?: string,
): Promise<Task> {
  const { data, error } = await sb.rpc("task_demote", {
    p_task_id: taskId,
    p_note: note ?? null,
    p_actor: "owner:cockpit-next",
  });
  if (error) throw new Error(errMsg(error, "task_demote failed"));
  return data as Task;
}

export type ReviewVerdictResult = {
  ok: boolean;
  from?: string;
  to?: string;
  error?: string;
};

/** task_review_verdict (T#######; T#######): QA/review stage verdict. Bounce needs a note. */
export async function taskReviewVerdict(
  sb: Sb,
  taskId: string,
  verdict: "pass" | "bounce",
  note?: string | null,
): Promise<ReviewVerdictResult> {
  const { data, error } = await sb.rpc("task_review_verdict", {
    p_task_id: taskId,
    p_verdict: verdict,
    p_note: note ?? null,
  });
  if (error) throw new Error(errMsg(error, "task_review_verdict failed"));
  return data as ReviewVerdictResult;
}

export type TaskReopenStatus =
  | "backlog"
  | "todo"
  | "doing"
  | "review"
  | "stuck";

/** CAS done → earlier stage (reopen a closed task). */
export async function reopenTask(
  sb: Sb,
  taskId: string,
  toStatus: TaskReopenStatus,
  note?: string,
): Promise<Task> {
  const { data, error } = await sb.rpc("task_reopen", {
    p_task_id: taskId,
    p_to_status: toStatus,
    p_note: note ?? null,
    p_actor: "owner:cockpit-next",
  });
  if (error) throw new Error(errMsg(error, "task_reopen failed"));
  return data as Task;
}

export type TaskMoveStatus = "backlog" | "todo" | "doing" | "review";

/** Human move between any non-terminal stages (T#######); todo re-fires dispatch. */
export async function moveTaskStatus(
  sb: Sb,
  taskId: string,
  toStatus: TaskMoveStatus,
  note?: string,
): Promise<Task> {
  const { data, error } = await sb.rpc("task_human_move", {
    p_task_id: taskId,
    p_to_status: toStatus,
    p_note: note ?? null,
    p_actor: "owner:cockpit-next",
  });
  if (error) throw new Error(errMsg(error, "task_human_move failed"));
  return data as Task;
}

/** CAS stuck→todo. Throws when the only target is refused (unmet deps / not stuck). */
export async function resumeTask(
  sb: Sb,
  taskId: string,
  note?: string,
): Promise<TaskResumeResult> {
  const { data, error } = await sb.rpc("task_resume", {
    p_task_ids: [taskId],
    p_note: note ?? null,
    p_actor: "owner:cockpit-next",
  });
  if (error) throw new Error(errMsg(error, "task_resume failed"));
  const result = data as TaskResumeResult;
  const resumed = Array.isArray(result?.resumed) ? result.resumed : [];
  if (!resumed.includes(taskId)) {
    const refuse = (result?.refused ?? []).find((r) => r.task_id === taskId);
    const why = refuse?.reason || "refused";
    if (why === "unmet_dependencies") {
      throw new Error(
        `task_resume: unmet dependencies (${refuse?.unmet ?? "?"}) — finish blockers first`,
      );
    }
    throw new Error(`task_resume: ${why}`);
  }
  return result;
}

/** Gated close: request ack then the operator-approve in one gesture. */
export async function closeTaskAsJoe(
  sb: Sb,
  taskIds: string[],
  note = "Close ack via Cockpit board",
): Promise<{ approvalId: string }> {
  const { data: approval, error } = await sb.rpc("task_request_close", {
    p_task_ids: taskIds,
    p_note: note,
    p_requested_by: "owner:cockpit-next",
  });
  if (error) throw new Error(errMsg(error, "task_request_close failed"));
  const id = (approval as { id: string }).id;
  const { error: upErr } = await sb
    .from("approvals")
    .update({
      status: "approved",
      decided_at: new Date().toISOString(),
      decision_notes: note,
    })
    .eq("id", id);
  if (upErr) throw new Error(errMsg(upErr, "approve close failed"));
  return { approvalId: id };
}

/**
 * Doing → review (work-channel loop). Calls task_request_close WITH a PR url,
 * which flips status doing→review and writes the pr task_link in the same
 * transaction (migration (earlier migration)) — but, unlike
 * closeTaskAsJoe, does NOT auto-approve the minted task_close_ack approval.
 * Review→done stays a genuine separate the operator action (approveTaskReview below).
 */
export async function requestTaskReview(
  sb: Sb,
  taskId: string,
  prUrl: string,
  note?: string,
): Promise<{ approvalId: string | null; task: Task | null }> {
  const cleanUrl = prUrl.trim();
  if (!cleanUrl) throw new Error("PR url required to request review");
  const { data: approval, error } = await sb.rpc("task_request_close", {
    p_task_ids: [taskId],
    p_note: note ?? "Doing → review",
    p_requested_by: "owner:cockpit-next",
    p_pr_url: cleanUrl,
  });
  if (error) throw new Error(errMsg(error, "task_request_close failed"));
  const { data: task } = await sb
    .from("tasks")
    .select("*")
    .eq("id", taskId)
    .maybeSingle();
  return {
    // T#######: a task with a reviewer/verifier goes to review with NO close-ack (null);
    // the card is minted only after every set role passes.
    approvalId: (approval as { id: string } | null)?.id ?? null,
    task: (task as Task) ?? null,
  };
}

/** Review → done: approve the task_close_ack approval task_request_close already
 * minted (never invents a new approval type — see task_review_status.sql notes). */
export async function approveTaskReview(
  sb: Sb,
  taskId: string,
  note?: string,
): Promise<{ approvalId: string; updated: number }> {
  const { data: links, error: linkErr } = await sb
    .from("approval_task_links")
    .select("approval_id")
    .eq("task_id", taskId)
    .eq("role", "target");
  if (linkErr) throw new Error(errMsg(linkErr, "approval_task_links lookup failed"));
  const approvalIds = [
    ...new Set((links ?? []).map((l) => (l as { approval_id: string }).approval_id)),
  ];
  if (approvalIds.length === 0) {
    throw new Error("No task_close_ack approval found for this task");
  }
  const { data: pending, error: apErr } = await sb
    .from("approvals")
    .select("id, created_at")
    .in("id", approvalIds)
    .eq("item_type", "task_close_ack")
    .eq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(1);
  if (apErr) throw new Error(errMsg(apErr, "approvals lookup failed"));
  const approvalId = pending?.[0]?.id as string | undefined;
  if (!approvalId) {
    throw new Error("No pending task_close_ack approval found for this task");
  }
  const updated = await resolveApproval(sb, approvalId, "approved", note);
  return { approvalId, updated };
}

export async function markStuck(
  sb: Sb,
  taskId: string,
  reason: string,
): Promise<Task> {
  const { data, error } = await sb.rpc("task_stuck", {
    p_task_id: taskId,
    p_reason: reason,
    p_actor: "owner:cockpit-next",
  });
  if (error) throw new Error(errMsg(error, "task_stuck failed"));
  return data as Task;
}

/** W4: create/update a scheduled task (RPC self-authorizes on may_schedule). */
export async function upsertScheduledTask(
  sb: Sb,
  input: {
    id?: string;
    project_id?: string;
    title?: string;
    schedule_cron?: string;
    scheduled_action?: string;
    scheduled_workflow_template_id?: string;
    scheduled_context_project_id?: string;
    assignee_type?: string;
    assignee_id?: string;
    domain?: string;
  },
): Promise<Record<string, unknown>> {
  const { data, error } = await sb.rpc("task_scheduled_upsert", {
    p_id: input.id ?? null,
    p_project_id: input.project_id ?? null,
    p_title: input.title ?? null,
    p_schedule_cron: input.schedule_cron ?? null,
    p_scheduled_action: input.scheduled_action ?? null,
    p_scheduled_workflow_template_id: input.scheduled_workflow_template_id ?? null,
    p_scheduled_context_project_id: input.scheduled_context_project_id ?? null,
    p_assignee_type: input.assignee_type ?? null,
    p_assignee_id: input.assignee_id ?? null,
    p_domain: input.domain ?? null,
    p_actor_user_id: null, // session JWT — RPC uses auth.uid() (G2)
  });
  if (error) throw new Error(errMsg(error, "task_scheduled_upsert failed"));
  return (data ?? {}) as Record<string, unknown>;
}

/** W4: enable scheduled task + bind ops job (ownership-gated at RPC). */
export async function enableScheduledTask(
  sb: Sb,
  taskId: string,
): Promise<Record<string, unknown>> {
  const { data, error } = await sb.rpc("task_scheduled_enable", {
    p_task_id: taskId,
    p_actor_user_id: null, // session JWT — RPC uses auth.uid() (G2)
  });
  if (error) throw new Error(errMsg(error, "task_scheduled_enable failed"));
  return (data ?? {}) as Record<string, unknown>;
}

/** T#######: routines manage — RPCs are ownership-gated (may_schedule); session JWT supplies the actor. */
export async function updateScheduledTask(
  sb: Sb,
  taskId: string,
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { data, error } = await sb.rpc("task_scheduled_update", {
    p_task_id: taskId,
    p_patch: patch,
    p_actor_user_id: null,
    p_token_id: null,
  });
  if (error) throw new Error(errMsg(error, "task_scheduled_update failed"));
  return (data ?? {}) as Record<string, unknown>;
}

export async function disableScheduledTask(
  sb: Sb,
  taskId: string,
): Promise<Record<string, unknown>> {
  const { data, error } = await sb.rpc("task_scheduled_disable", {
    p_task_id: taskId,
    p_actor_user_id: null,
    p_token_id: null,
  });
  if (error) throw new Error(errMsg(error, "task_scheduled_disable failed"));
  return (data ?? {}) as Record<string, unknown>;
}

export async function deleteScheduledTask(
  sb: Sb,
  taskId: string,
): Promise<Record<string, unknown>> {
  const { data, error } = await sb.rpc("task_scheduled_delete", {
    p_task_id: taskId,
    p_actor_user_id: null,
    p_token_id: null,
  });
  if (error) throw new Error(errMsg(error, "task_scheduled_delete failed"));
  return (data ?? {}) as Record<string, unknown>;
}

/**
 * Attach `task_short_ids` (uuid → `T#######`) to every approval that references
 * a task via `metadata.task_ids`.
 *
 * The approval card used to render the bare task uuid as its own link label —
 * the single most unreadable string on the operator's most-used surface. The short id is
 * DISPLAY ONLY: the link still navigates by uuid, and nothing here becomes a
 * join key.
 *
 * ONE batched query for the whole page (not one per card), and best-effort by
 * contract: an approvals list without labels is degraded, an approvals list
 * that failed to load is broken. Mutates in place and returns the same array.
 */
async function enrichApprovalTaskShortIds(
  sb: Sb,
  rows: Approval[],
): Promise<Approval[]> {
  const ids = new Set<string>();
  for (const row of rows) {
    const metaIds = row.metadata?.task_ids;
    const oaIds = row.on_approve?.task_ids;
    for (const raw of [metaIds, oaIds]) {
      if (!Array.isArray(raw)) continue;
      for (const id of raw) {
        if (typeof id === "string" && id) ids.add(id);
      }
    }
  }
  if (!ids.size) return rows;

  const { data, error } = await sb
    .from("tasks")
    .select("id, short_id")
    .in("id", [...ids]);
  if (error) throw new Error(errMsg(error, "task short_id lookup failed"));

  const byId = new Map<string, string>();
  for (const t of (data ?? []) as { id: string; short_id: string | null }[]) {
    if (t.short_id) byId.set(t.id, t.short_id);
  }
  if (!byId.size) return rows;

  for (const row of rows) {
    const metaIds = row.metadata?.task_ids;
    const oaIds = row.on_approve?.task_ids;
    const map: Record<string, string> = {};
    for (const raw of [metaIds, oaIds]) {
      if (!Array.isArray(raw)) continue;
      for (const id of raw) {
        const short = typeof id === "string" ? byId.get(id) : undefined;
        if (short) map[id] = short;
      }
    }
    if (Object.keys(map).length) row.task_short_ids = map;
  }
  return rows;
}

/**
 * T#######: attach `close_ack_prs` to every pending `task_close_ack` card —
 * the PR(s) approving it will merge. Reads the same task↔PR junction
 * `task-close-gate` merges from (`task_prs_list`, owner-scoped per card owner),
 * plus the card's own `metadata.pr_url`. Best-effort: on failure the field
 * stays absent and the card says it MAY merge linked PRs.
 */
async function enrichApprovalCloseAckPrs(
  sb: Sb,
  rows: Approval[],
): Promise<Approval[]> {
  const cards = rows.filter((r) => r.item_type === "task_close_ack");
  if (!cards.length) return rows;
  const owners = [...new Set(cards.map((r) => r.owner_user_id).filter((v): v is string => Boolean(v)))];
  const bindings: TaskPrBinding[] = [];
  for (const owner of owners) {
    const { data, error } = await sb.rpc("task_prs_list", { p_owner_user_id: owner });
    if (error) throw new Error(errMsg(error, "task_prs_list failed"));
    bindings.push(...((data ?? []) as TaskPrBinding[]));
  }
  const cardTaskIds = (row: Approval): string[] =>
    [row.metadata?.task_ids, row.on_approve?.task_ids]
      .flatMap((raw) => (Array.isArray(raw) ? raw : []))
      .filter((v): v is string => typeof v === "string" && v.length > 0);

  // T#######: cached PR state, so a PR closed without merging (an abandoned
  // attempt) is shown as skipped and never named as something the click merges.
  // Unknown state (PR not cached / lookup failed) is never treated as closed.
  const states = new Map<string, PrState>();
  const candidates = cards.flatMap((row) => closeAckPrSets(cardTaskIds(row), bindings, row.metadata).prs);
  const repos = [...new Set(candidates.map((p) => p.repo).filter((v): v is string => Boolean(v)))];
  const numbers = [...new Set(candidates.map((p) => p.number).filter((v): v is number => v != null))];
  if (repos.length && numbers.length) {
    const { data: prRows, error: prErr } = await sb
      .from("github_pull_requests")
      .select("repo_full_name, number, state")
      .in("repo_full_name", repos)
      .in("number", numbers);
    // A failed state lookup degrades to "state unknown" (nothing skipped) rather
    // than dropping the PR list from the card.
    if (prErr) console.warn(`[close_ack_prs] github_pull_requests state lookup failed: ${prErr.message}`);
    for (const p of (prErr ? [] : prRows ?? []) as Array<{ repo_full_name: string; number: number; state: string | null }>) {
      if (p.state === "open" || p.state === "merged" || p.state === "closed") {
        states.set(prStateKey(p.repo_full_name, p.number), p.state);
      }
    }
  }

  for (const row of cards) {
    const sets = closeAckPrSets(cardTaskIds(row), bindings, row.metadata, states);
    row.close_ack_prs = sets.prs;
    row.close_ack_skipped_prs = sets.skipped;
  }
  return rows;
}

const FK_TABLE: Record<string, string> = {
  account_id: "accounts",
  campaign_id: "campaigns",
  deal_id: "deals",
  client_account_id: "accounts",
  end_customer_account_id: "accounts",
  bill_to_account_id: "accounts",
  referring_partner_account_id: "accounts",
  partner_account_id: "accounts",
  parent_id: "territories",
};

/** Resolve FK uuids on on_approve.fields to names so the card never shows a uuid. */
async function enrichApprovalFkLabels(
  sb: Sb,
  rows: Approval[],
): Promise<Approval[]> {
  const byTable = new Map<string, Set<string>>();
  for (const row of rows) {
    const fields = row.on_approve?.fields;
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) continue;
    for (const [key, val] of Object.entries(fields as Record<string, unknown>)) {
      const table = FK_TABLE[key];
      if (!table || typeof val !== "string") continue;
      if (!/^[0-9a-f-]{36}$/i.test(val)) continue;
      if (!byTable.has(table)) byTable.set(table, new Set());
      byTable.get(table)!.add(val);
    }
  }
  const nameById = new Map<string, string>();
  for (const [table, ids] of byTable) {
    const col = table === "contacts" ? "full_name" : "name";
    const { data, error } = await sb.from(table).select(`id, ${col}`).in("id", [...ids]);
    if (error) throw new Error(errMsg(error, `${table} fk label lookup failed`));
    for (const r of (data ?? []) as { id: string; name?: string; full_name?: string }[]) {
      const label = r.name || r.full_name;
      if (label) nameById.set(r.id, label);
    }
  }
  if (!nameById.size) return rows;
  for (const row of rows) {
    const fields = row.on_approve?.fields;
    if (!fields || typeof fields !== "object") continue;
    const map: Record<string, string> = { ...(row.fk_labels ?? {}) };
    for (const [key, val] of Object.entries(fields as Record<string, unknown>)) {
      if (typeof val === "string" && nameById.has(val)) map[key] = nameById.get(val)!;
    }
    if (Object.keys(map).length) row.fk_labels = map;
  }
  return rows;
}

/**
 * Pending queue only. Bound is 500 (prod has ~30 pending; a count of the
 * whole table is cheap, an unbounded select+enrich of decided rows is not).
 * Enrichment is best-effort and must not issue per-card queries — T#######
 * analysis objects stay in metadata and render client-side.
 */
export async function listPendingApprovals(sb: Sb): Promise<Approval[]> {
  const { data, error } = await sb
    .from("approvals")
    .select(
      "id, item_type, item_id, status, title, summary, metadata, on_approve, item_snapshot, wiki_source_path, owner_user_id, created_at, confidence, decision_answer_id",
    )
    .eq("status", "pending")
    .order("confidence", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) throw new Error(errMsg(error, "list approvals failed"));
  let rows = (data ?? []) as Approval[];
  try {
    rows = await enrichApprovalRelated(sb, rows);
  } catch (e) {
    // Non-fatal — list still useful without chips.
    console.error(
      "listPendingApprovals enrich:",
      e instanceof Error ? e.message : e,
    );
  }
  try {
    // Separate try from the chips enrichment on purpose: a failure in one must
    // not cost the other, and neither may cost the list itself.
    rows = await enrichApprovalTaskShortIds(sb, rows);
  } catch (e) {
    console.error(
      "listPendingApprovals short_id enrich:",
      e instanceof Error ? e.message : e,
    );
  }
  try {
    rows = await enrichApprovalFkLabels(sb, rows);
  } catch (e) {
    console.error(
      "listPendingApprovals fk label enrich:",
      e instanceof Error ? e.message : e,
    );
  }
  try {
    rows = await enrichApprovalCloseAckPrs(sb, rows);
  } catch (e) {
    console.error("close-ack PR enrich:", e instanceof Error ? e.message : e);
  }
  try {
    // T#######: dependency order. Non-fatal — missing rpc ⇒ all 'ready',
    // original order (confidence desc, created_at desc).
    rows = applyDependencyState(rows, await fetchApprovalDependencyState(sb));
    rows = sortByDependencyOrder(rows);
  } catch (e) {
    console.error("dependency enrich:", e instanceof Error ? e.message : e);
  }
  return rows;
}

const APPROVAL_LIST_COLS =
  "id, item_type, item_id, status, title, summary, metadata, on_approve, item_snapshot, wiki_source_path, owner_user_id, created_at, confidence, decision_answer_id, decided_at, decision_notes, updated_at";

/**
 * Approvals for one dash-chart bucket. Pending queue stays on
 * listPendingApprovals. Same enrichment, same 500 cap.
 */
export async function listApprovalsForDashStatus(
  sb: Sb,
  status: DashApprovalStatus,
): Promise<Approval[]> {
  let q = sb.from("approvals").select(APPROVAL_LIST_COLS);
  if (status === "open") q = q.eq("status", "pending");
  else if (status === "approved") q = q.eq("status", "approved");
  else if (status === "backlog") {
    q = q.eq("status", "rejected").eq("metadata->>dismiss_kind", "backlog");
  } else {
    q = q
      .eq("status", "rejected")
      .or("metadata->>dismiss_kind.is.null,metadata->>dismiss_kind.neq.backlog");
  }
  // Decided buckets feed Approvals → History (T#######): newest decision
  // first. updated_at is bumped by the decision itself (decided_at can be
  // null on older rows), so the 500-row window is the most recent decisions;
  // the client re-sorts on decided_at ?? updated_at.
  const ordered =
    status === "open"
      ? q
          .order("confidence", { ascending: false, nullsFirst: false })
          .order("created_at", { ascending: false })
      : q
          .order("updated_at", { ascending: false })
          .order("created_at", { ascending: false });
  const { data, error } = await ordered.limit(500);
  if (error) throw new Error(errMsg(error, "list approvals failed"));
  let rows = ((data ?? []) as Approval[]).filter((r) => approvalDashBucket(r) === status);
  try {
    rows = await enrichApprovalRelated(sb, rows);
  } catch (e) {
    console.error("listApprovalsForDashStatus enrich:", e instanceof Error ? e.message : e);
  }
  try {
    rows = await enrichApprovalTaskShortIds(sb, rows);
  } catch (e) {
    console.error("listApprovalsForDashStatus short_id enrich:", e instanceof Error ? e.message : e);
  }
  try {
    rows = await enrichApprovalFkLabels(sb, rows);
  } catch (e) {
    console.error("listApprovalsForDashStatus fk label enrich:", e instanceof Error ? e.message : e);
  }
  try {
    rows = await enrichApprovalCloseAckPrs(sb, rows);
  } catch (e) {
    console.error("close-ack PR enrich:", e instanceof Error ? e.message : e);
  }
  return rows;
}

/** Single-approval fetch by id, ANY status (T####### — the drawer deep link
 * must still open an already-decided approval, which `listPendingApprovals`
 * excludes by design). Same enrichment passes as the list, each independently
 * best-effort so a failure in one never costs the base row. Returns null when
 * the row doesn't exist or RLS hides it. */
export async function getApprovalById(
  sb: Sb,
  id: string,
): Promise<Approval | null> {
  const { data, error } = await sb
    .from("approvals")
    .select(
      "id, item_type, item_id, status, title, summary, metadata, on_approve, item_snapshot, wiki_source_path, owner_user_id, created_at, confidence, decision_answer_id",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(errMsg(error, "get approval failed"));
  if (!data) return null;
  let rows = [data as Approval];
  try {
    rows = await enrichApprovalRelated(sb, rows);
  } catch (e) {
    console.error("getApprovalById enrich:", e instanceof Error ? e.message : e);
  }
  try {
    rows = await enrichApprovalTaskShortIds(sb, rows);
  } catch (e) {
    console.error(
      "getApprovalById short_id enrich:",
      e instanceof Error ? e.message : e,
    );
  }
  try {
    rows = await enrichApprovalFkLabels(sb, rows);
  } catch (e) {
    console.error(
      "getApprovalById fk label enrich:",
      e instanceof Error ? e.message : e,
    );
  }
  try {
    rows = await enrichApprovalCloseAckPrs(sb, rows);
  } catch (e) {
    console.error("close-ack PR enrich:", e instanceof Error ? e.message : e);
  }
  return rows[0] ?? null;
}

/** Returns the number of rows updated (0 = the approval was no longer
 * pending, e.g. already decided on another device — REVIEW-FIX #7). */
/** T#######: an approve on an option question card that picked no option. The
 * routes map it to HTTP 422. */
export class ApprovalOptionRequiredError extends Error {
  options: string[];
  constructor(message: string, options: string[] = []) {
    super(message);
    this.name = "ApprovalOptionRequiredError";
    this.options = options;
  }
}

/** T####### server guard: refuse status=approved on a `cockpit_question` that
 * carries options unless the note starts with `selected:`. Reject is never
 * refused. Reads only pending rows (a decided card falls through to the normal
 * no-op update). */
export async function assertOptionPicked(
  sb: Sb,
  id: string,
  status: "approved" | "rejected",
  note?: string,
): Promise<void> {
  if (status !== "approved") return;
  const { data, error } = await sb
    .from("approvals")
    .select("item_type, metadata, item_snapshot")
    .eq("id", id)
    .eq("status", "pending")
    .maybeSingle();
  if (error) throw new Error(errMsg(error, "approval lookup failed"));
  if (!data) return;
  const row = data as {
    item_type: string;
    metadata: Record<string, unknown> | null;
    item_snapshot: Record<string, unknown> | null;
  };
  const violation = optionApproveViolation(row, status, note);
  if (violation) throw new ApprovalOptionRequiredError(violation, approvalOptions(row) ?? []);
}

export async function resolveApproval(
  sb: Sb,
  id: string,
  status: "approved" | "rejected",
  note?: string,
  opts?: { override?: boolean },
): Promise<number> {
  await assertOptionPicked(sb, id, status, note);
  if (opts?.override && status === "approved") {
    // T####### "approve anyway": one RPC authorises, approves and consumes the
    // override in a single transaction (session JWT records the human).
    const { data, error } = await sb.rpc("resolve_approval_override", {
      p_id: id,
      p_notes: note ?? null,
    });
    if (error) {
      throw waitingErrorFrom(error) ?? new Error(errMsg(error, "resolve approval failed"));
    }
    return (data as { resolved?: boolean } | null)?.resolved === true ? 1 : 0;
  }
  const patch: Record<string, unknown> = {
    status,
    decided_at: new Date().toISOString(),
    decision_notes: note ?? null,
  };
  const { data, error } = await sb
    .from("approvals")
    .update(patch)
    .eq("id", id)
    .eq("status", "pending")
    .select("id");
  if (error) {
    throw waitingErrorFrom(error) ?? new Error(errMsg(error, "resolve approval failed"));
  }
  return data?.length ?? 0;
}

/**
 * T####### — "Backlog" on ANY approval card: dismiss the card only. Marks the
 * approval `rejected` with `metadata.dismiss_kind = 'backlog'` in the same
 * UPDATE; the task-mutating reject triggers (wiki_task_proposed cancel,
 * task_close_ack send-back) early-return on that marker, so the linked task
 * is left exactly where it was.
 */
export async function backlogApproval(
  sb: Sb,
  id: string,
  note?: string,
): Promise<number> {
  const { data: cur, error: readErr } = await sb
    .from("approvals")
    .select("metadata")
    .eq("id", id)
    .eq("status", "pending")
    .maybeSingle();
  if (readErr) throw new Error(errMsg(readErr, "approval lookup failed"));
  if (!cur) return 0;
  const metadata = {
    ...((cur.metadata as Record<string, unknown> | null) ?? {}),
    dismiss_kind: "backlog",
  };
  const { data, error } = await sb
    .from("approvals")
    .update({
      status: "rejected",
      metadata,
      decided_at: new Date().toISOString(),
      decision_notes: note ?? null,
    })
    .eq("id", id)
    .eq("status", "pending")
    .select("id");
  if (error) throw new Error(errMsg(error, "backlog approval failed"));
  return data?.length ?? 0;
}

/**
 * T####### — Reject a `task_promote` approval AND cancel its linked task(s),
 * via `public.task_cancel` (never a bespoke UPDATE — see `(internal agent config)
 * mcp-tool-design.md`-style "one cancel path" discipline). This is the "Reject"
 * action on a promote card; the plain `resolveApproval(..., "rejected")` above
 * is now the "Backlog" action for the same card (dismiss the card, leave the
 * task in backlog untouched).
 *
 * No partial reject: if ANY linked task fails to cancel, the approval is left
 * pending and the whole call throws (same "no partial, no silent no-op"
 * contract as `close-approve`) — the operator sees the error and can retry rather than
 * a card that silently half-applied. A task already cancelled by another path
 * (e.g. TaskDrawer) surfaces as a normal task_cancel error ("already terminal")
 * and blocks the reject the same way, since that's still a real disagreement
 * worth surfacing rather than swallowing.
 */
export async function rejectApprovalCancelTasks(
  sb: Sb,
  approvalId: string,
  note?: string,
): Promise<{ approval: Approval | null; cancelled: string[] }> {
  const { data: approval, error: apErr } = await sb
    .from("approvals")
    .select("id, item_type, status, metadata, on_approve")
    .eq("id", approvalId)
    .maybeSingle();
  if (apErr) throw new Error(errMsg(apErr, "approval lookup failed"));
  if (!approval) throw new Error("approval not found");
  if (approval.item_type !== "task_promote") {
    throw new Error(
      `reject-cancel is only for task_promote approvals (got ${approval.item_type})`,
    );
  }
  if (approval.status !== "pending") {
    throw new Error(`approval is ${approval.status}, not pending`);
  }

  const metaIds = Array.isArray((approval.metadata as Record<string, unknown> | null)?.task_ids)
    ? ((approval.metadata as Record<string, unknown>).task_ids as unknown[])
    : [];
  const oaIds = Array.isArray((approval.on_approve as Record<string, unknown> | null)?.task_ids)
    ? ((approval.on_approve as Record<string, unknown>).task_ids as unknown[])
    : [];
  let taskIds = [
    ...new Set(
      [...metaIds, ...oaIds].filter(
        (v): v is string => typeof v === "string" && v.trim().length > 0,
      ),
    ),
  ];
  if (!taskIds.length) {
    const { data: links, error: linkErr } = await sb
      .from("approval_task_links")
      .select("task_id")
      .eq("approval_id", approvalId)
      .eq("role", "target");
    if (linkErr) throw new Error(errMsg(linkErr, "approval_task_links lookup failed"));
    taskIds = [
      ...new Set(
        (links ?? [])
          .map((l) => l.task_id as string)
          .filter((v): v is string => Boolean(v)),
      ),
    ];
  }
  if (!taskIds.length) {
    throw new Error("no linked tasks found on this approval — nothing to cancel");
  }

  const reason = note?.trim() || `Approval ${approvalId} rejected in Cockpit`;
  const cancelled: string[] = [];
  const errors: string[] = [];
  for (const taskId of taskIds) {
    try {
      await cancelTask(sb, taskId, reason);
      cancelled.push(taskId);
    } catch (e) {
      errors.push(`${taskId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (errors.length) {
    throw new Error(
      `task cancel failed for ${errors.length} of ${taskIds.length} linked task(s): ${errors.join("; ")}`,
    );
  }

  const updated = await resolveApproval(sb, approvalId, "rejected", note);
  if (!updated) {
    throw new Error(
      "linked task(s) cancelled, but the approval was no longer pending — it may have been decided elsewhere",
    );
  }

  const { data: final } = await sb
    .from("approvals")
    .select(
      "id, item_type, item_id, status, title, summary, metadata, on_approve, item_snapshot, wiki_source_path, owner_user_id, created_at, confidence, decision_answer_id",
    )
    .eq("id", approvalId)
    .maybeSingle();

  return { approval: (final as Approval) ?? null, cancelled };
}

/** Mass resolve pending approvals (same fields as resolveApproval). */
export async function resolveApprovals(
  sb: Sb,
  ids: string[],
  status: "approved" | "rejected",
  note?: string,
): Promise<{ updated: number }> {
  const clean = [...new Set(ids.map((id) => String(id || "").trim()).filter(Boolean))];
  if (!clean.length) return { updated: 0 };
  const { data, error } = await sb
    .from("approvals")
    .update({
      status,
      decided_at: new Date().toISOString(),
      decision_notes: note ?? null,
    })
    .in("id", clean)
    .eq("status", "pending")
    .select("id");
  if (error) {
    throw waitingErrorFrom(error) ?? new Error(errMsg(error, "bulk resolve approvals failed"));
  }
  return { updated: (data || []).length };
}

export async function listComments(
  sb: Sb,
  opts: {
    status?: string | null;
    domain?: string | null;
    relatedType?: string | null;
    relatedId?: string | null;
    limit?: number;
  } = {},
): Promise<Comment[]> {
  const { data, error } = await sb.rpc("comment_list", {
    p_status: opts.status ?? null,
    p_domain: opts.domain ?? null,
    p_related_type: opts.relatedType ?? null,
    p_related_id: opts.relatedId ?? null,
    p_limit: opts.limit ?? 100,
  });
  if (error) throw new Error(errMsg(error, "comment_list failed"));
  return (data ?? []) as Comment[];
}

/** Single-comment fetch (T####### — the drawer deep link needs one comment by
 * id; `comment_list` only supports status/domain/related filters, and a
 * decided/read comment may not match any of those). Returns null rather than
 * throwing when the row doesn't exist or RLS hides it — same "not found"
 * shape the entity drawer already expects. */
export async function getCommentById(
  sb: Sb,
  id: string,
): Promise<Comment | null> {
  const { data, error } = await sb
    .from("comments")
    .select(
      "id, body, domain, author_user_id, author_runtime_id, status, assignee_runtime_id, owner_user_id, created_at, metadata",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(errMsg(error, "get comment failed"));
  return (data as Comment) ?? null;
}

export async function createComment(
  sb: Sb,
  input: {
    body: string;
    domain?: string;
    related?: { type: string; id: string }[];
  },
  authorUserId: string,
): Promise<Comment> {
  const { data, error } = await sb.rpc("comment_create", {
    p_body: input.body,
    p_domain: input.domain ?? "shared",
    p_author_user_id: authorUserId,
    p_related: input.related ?? null,
  });
  if (error) throw new Error(errMsg(error, "comment_create failed"));
  return data as Comment;
}

export async function setCommentStatus(
  sb: Sb,
  commentId: string,
  status: "acknowledged" | "applied" | "dismissed",
): Promise<Comment> {
  const { data, error } = await sb.rpc("comment_set_status", {
    p_comment_id: commentId,
    p_status: status,
    p_processed_by: "owner:cockpit-next",
  });
  if (error) throw new Error(errMsg(error, "comment_set_status failed"));
  return data as Comment;
}

/** Aggregate payload powering Campaigns / Sales / Projects mirrors (+ Edge parity). */
export type CockpitData = {
  generated_at?: string;
  header?: { today?: string };
  approvals?: { total_pending?: number; items?: Approval[] };
  notifications?: { unread?: number; items?: unknown[] };
  timeline?: { briefs?: unknown[]; meetings?: unknown[] };
  sales?: { deals?: DealRow[] };
  projects?: { items?: ProjectRow[] };
  campaigns?: { campaigns?: CampaignRow[] };
  crm?: { accounts?: CrmAccountRow[]; contacts?: CrmContactRow[] };
  territories?: { items?: TerritoryRow[] };
  pipeline?: {
    members?: PipelineMemberRow[];
    prospects?: PipelineProspectRow[];
    intake?: IntakeRow[];
  };
  /** Typed in lib/cbmainOps.ts when consumed by Ops tabs. */
  kb_health?: unknown;
  queue?: unknown;
  feedback?: unknown;
};

export type DealRow = {
  id: string;
  name?: string;
  stage?: string | null;
  status?: string | null;
  amount?: number | null;
  domain?: string | null;
  account_id?: string | null;
  /** Joined in /cockpit/api/sales — not from cockpit_data RPC. */
  account_name?: string | null;
  campaign_id?: string | null;
  campaign_name?: string | null;
  updated_at?: string | null;
  metadata?: Record<string, unknown> | null;
};

export type ProjectRow = {
  id: string;
  name?: string;
  status?: string | null;
  classification?: string | null;
  domain?: string | null;
  account_id?: string | null;
  client_account_id?: string | null;
  account_name?: string | null;
  client_account_name?: string | null;
  updated_at?: string | null;
  metadata?: Record<string, unknown> | null;
};

export type CampaignRow = {
  id: string;
  name?: string;
  status?: string | null;
  domain?: string | null;
  updated_at?: string | null;
  metadata?: Record<string, unknown> | null;
  /** Linked ICP profile slugs via campaign_icps (T####### Phase 2). */
  icp_slugs?: string[] | null;
};

export type CrmAccountRow = {
  id: string;
  name?: string | null;
  domain?: string | null;
  website?: string | null;
  industry?: string | null;
  lifecycle_stage?: string | null;
  summary?: string | null;
  last_enriched_at?: string | null;
  updated_at?: string | null;
  wiki_path?: string | null;
  domain_tag?: string | null;
  /** T####### Phase 2 — icp-scoring-worker/account_fit_score-written. */
  icp_tier?: string | null;
  fit_score?: number | null;
};

export type CrmContactRow = {
  id: string;
  full_name?: string | null;
  email?: string | null;
  title?: string | null;
  account_id?: string | null;
  lifecycle_stage?: string | null;
  contact_kind?: string | null;
  updated_at?: string | null;
  wiki_path?: string | null;
  domain_tag?: string | null;
};

export type TerritoryRow = {
  id: string;
  slug?: string | null;
  name?: string | null;
  partner_account_id?: string | null;
  partner_account_name?: string | null;
  parent_id?: string | null;
  dimensions?: Record<string, unknown> | null;
  partner_fy?: string | null;
  status?: string | null;
  coverage_count?: number | null;
  updated_at?: string | null;
  domain_tag?: string | null;
};

export type PipelineMemberRow = {
  id: string;
  campaign_id?: string | null;
  campaign_name?: string | null;
  contact_id?: string | null;
  account_id?: string | null;
  target_name?: string | null;
  target_type?: string | null;
  member_status?: string | null;
  added_at?: string | null;
  status_changed_at?: string | null;
  domain_tag?: string | null;
};

export type PipelineProspectRow = {
  id: string;
  kind?: "account" | "contact" | null;
  name?: string | null;
  email?: string | null;
  domain?: string | null;
  account_id?: string | null;
  lifecycle_stage?: string | null;
  updated_at?: string | null;
  domain_tag?: string | null;
};

export type IntakeRow = {
  id: string;
  campaign_id?: string | null;
  campaign_name?: string | null;
  account_id?: string | null;
  contact_id?: string | null;
  company_name_raw?: string | null;
  role_title?: string | null;
  status?: string | null;
  dq_reason?: string | null;
  source?: string | null;
  source_url?: string | null;
  posted_at?: string | null;
  created_at?: string | null;
  domain_tag?: string | null;
};

/**
 * `bounds` (T#######) forwards to the RPC's `p_from`/`p_to` — currently only
 * `getCalendarGrid` passes them, to scope the fused-timeline arms to a visible
 * date window. Omitted (every other caller) → both stay NULL server-side,
 * which is a no-op on every existing slice (see the migration's header for
 * why this is safe: arms A/B/C fall back to their prior unbounded/default
 * behavior when the caller supplies neither bound).
 */
export async function getCockpitData(
  sb: Sb,
  bounds?: { from?: string | null; to?: string | null },
): Promise<CockpitData> {
  const { data, error } = await sb.rpc("cockpit_data", {
    p_from: bounds?.from ?? null,
    p_to: bounds?.to ?? null,
  });
  if (error) throw new Error(errMsg(error, "cockpit_data failed"));
  return (data ?? {}) as CockpitData;
}

export type AgentRuntime = {
  id: string;
  name: string;
  runtime: string;
  endpoint_url?: string | null;
  enabled: boolean;
  has_token?: boolean;
  created_at?: string;
  updated_at?: string;
};

export type AgentRuntimeKind =
  | "cursor_automation"
  | "claude_ccr"
  | "claude_ccma"
  | "cursor_cloud"
  | "grok_bot";

/**
 * The canonical (value, label) list for every real agent-runtime type — the
 * SAME list the Create-runtime form (AgentsSettings) populates its <select>
 * from (T#######). Any other surface that needs to enumerate or group by
 * runtime type (e.g. the runtime heatmap) imports this instead of
 * hardcoding a second list, so a type added here shows up everywhere at once.
 */
export const AGENT_RUNTIME_OPTIONS: { value: AgentRuntimeKind; label: string }[] = [
  { value: "cursor_automation", label: "Cursor Automation (webhook)" },
  { value: "claude_ccr", label: "Claude CCR" },
  { value: "claude_ccma", label: "Claude CCMA (later)" },
  { value: "cursor_cloud", label: "Cursor Cloud (in-app)" },
  { value: "grok_bot", label: "Grok Bots (webhook)" },
];

/** the operator + agent assignee options for task create (enabled only). */
export async function listAgentRuntimes(
  sb: Sb,
  opts: { includeDisabled?: boolean } = {},
): Promise<AgentRuntime[]> {
  const { data, error } = await sb.rpc("ops_agent_runtime_list", {});
  if (error) throw new Error(errMsg(error, "ops_agent_runtime_list failed"));
  const rows = (data ?? []) as AgentRuntime[];
  if (!Array.isArray(rows)) return [];
  if (opts.includeDisabled) return rows;
  return rows.filter((r) => r.enabled !== false);
}

export async function upsertAgentRuntime(
  sb: Sb,
  input: {
    name: string;
    runtime: AgentRuntimeKind;
    endpointUrl: string;
    /** Omit / blank for cursor_cloud (Integrations key). */
    token?: string;
    enabled?: boolean;
  },
): Promise<AgentRuntime> {
  const { data, error } = await sb.rpc("ops_agent_runtime_upsert", {
    p_name: input.name,
    p_runtime: input.runtime,
    p_endpoint_url: input.endpointUrl,
    p_token: input.token?.trim() ? input.token.trim() : null,
    p_enabled: input.enabled ?? true,
  });
  if (error) throw new Error(errMsg(error, "ops_agent_runtime_upsert failed"));
  return data as AgentRuntime;
}

/**
 * Update a runtime BY ID — the only rename-safe path (upsert keys on name, so
 * saving under a new name would mint a second row and orphan job bindings).
 * Omitted fields are left unchanged; omit `token` to keep the Vault secret.
 */
export async function updateAgentRuntime(
  sb: Sb,
  id: string,
  patch: {
    name?: string;
    runtime?: AgentRuntimeKind;
    endpointUrl?: string;
    token?: string;
    enabled?: boolean;
  },
): Promise<AgentRuntime> {
  const { data, error } = await sb.rpc("ops_agent_runtime_update", {
    p_id: id,
    p_name: patch.name ?? null,
    p_runtime: patch.runtime ?? null,
    p_endpoint_url: patch.endpointUrl ?? null,
    p_token: patch.token ?? null,
    p_enabled: patch.enabled ?? null,
  });
  if (error) throw new Error(errMsg(error, "ops_agent_runtime_update failed"));
  return data as AgentRuntime;
}

export async function disableAgentRuntime(
  sb: Sb,
  id: string,
): Promise<void> {
  const { error } = await sb.rpc("ops_agent_runtime_disable", { p_id: id });
  if (error) throw new Error(errMsg(error, "ops_agent_runtime_disable failed"));
}

export type ProviderConnection = {
  id: string;
  provider: string;
  label?: string | null;
  account_email?: string | null;
  created_at?: string;
};

/** Sync state of the signed-in person's Google accounts (T#######). */
export async function googleSyncStatus(sb: Sb): Promise<GoogleSyncStatus> {
  const { data, error } = await sb.rpc("google_sync_status");
  if (error) throw new Error(errMsg(error, "google_sync_status failed"));
  return data as GoogleSyncStatus;
}

/** Scheduled X posts: job, daily limit, posts today, last error (T#######). */
export async function xPostsStatus(sb: Sb): Promise<XPostsStatus> {
  const { data, error } = await sb.rpc("cockpit_x_posts_get");
  if (error) throw new Error(errMsg(error, "cockpit_x_posts_get failed"));
  return data as XPostsStatus;
}

export async function listProviderConnections(
  sb: Sb,
): Promise<ProviderConnection[]> {
  const { data, error } = await sb
    .from("user_provider_connections")
    .select("id, provider, label, account_email, created_at")
    .in("provider", ["google", "x", "github", "instagram", "tiktok"])
    .is("revoked_at", null)
    .order("created_at", { ascending: false });
  if (error) throw new Error(errMsg(error, "list connections failed"));
  return (data ?? []) as ProviderConnection[];
}

/** Call Edge oauth-integrations with the caller's JWT. */
export async function oauthIntegrations(
  accessToken: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
  if (!base) throw new Error("NEXT_PUBLIC_SUPABASE_URL missing");
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
  const res = await fetch(`${base}/functions/v1/oauth-integrations`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      apikey: anon,
      "Content-Type": "application/json",
    },
    // api_url: on a local stack the function cannot know the address a browser reaches it on.
    body: JSON.stringify({ ...body, api_url: base }),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const msg =
      typeof json.error === "string" ? json.error : `oauth HTTP ${res.status}`;
    throw new Error(msg);
  }
  return json;
}

/** PAT / API token row from `list_api_tokens`. */
export type ApiToken = {
  id: string;
  name: string;
  token_prefix: string;
  /** Denormalized effective scopes (sets ∪ extras, active only). */
  scopes: string[];
  /** Freeform scopes beyond permission sets. */
  extra_scopes?: string[];
  permission_set_ids?: string[];
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
  /** Home workspace. Null only on rows minted before the column was selected. */
  workspace_id?: string;
};

export type IssuedApiToken = {
  id: string;
  token_plaintext: string;
  prefix: string;
  expires_at: string | null;
};

export type PatTtlPreset = "1h" | "24h" | "7d" | "30d" | "forever";

export async function listPatAllowedScopes(sb: Sb): Promise<string[]> {
  const { data, error } = await sb.rpc("pat_allowed_scopes_list");
  if (error) throw new Error(errMsg(error, "pat_allowed_scopes_list failed"));
  return (data ?? []) as string[];
}

export async function listApiTokens(sb: Sb): Promise<ApiToken[]> {
  const { data, error } = await sb.rpc("list_api_tokens");
  if (error) throw new Error(errMsg(error, "list_api_tokens failed"));
  return (data ?? []) as ApiToken[];
}

export async function issueApiToken(
  sb: Sb,
  input: {
    name: string;
    scopes: string[];
    setIds?: string[];
    ttlPreset: PatTtlPreset;
    /** Active membership to bind. Omit to let the RPC derive the sole membership. */
    workspaceId?: string;
  },
): Promise<IssuedApiToken> {
  const { data, error } = await sb.rpc("issue_api_token", {
    p_name: input.name,
    p_scopes: input.scopes,
    p_ttl_preset: input.ttlPreset,
    p_set_ids: input.setIds ?? [],
    ...(input.workspaceId ? { p_workspace_id: input.workspaceId } : {}),
  });
  if (error) throw new Error(errMsg(error, "issue_api_token failed"));
  const row = (Array.isArray(data) ? data[0] : data) as Record<
    string,
    unknown
  > | null;
  if (!row) throw new Error("issue_api_token returned empty");
  return {
    id: String(row.out_id ?? row.id ?? ""),
    token_plaintext: String(
      row.out_token_plaintext ?? row.token_plaintext ?? "",
    ),
    prefix: String(row.out_prefix ?? row.prefix ?? ""),
    expires_at: (row.out_expires_at ?? row.expires_at ?? null) as string | null,
  };
}

export async function revokeApiToken(sb: Sb, id: string): Promise<void> {
  const { error } = await sb.rpc("revoke_api_token", { p_id: id });
  if (error) throw new Error(errMsg(error, "revoke_api_token failed"));
}

export async function updateApiTokenScopes(
  sb: Sb,
  id: string,
  scopes: string[],
): Promise<{ scopes: string[]; dropped: string[] }> {
  const allowed = new Set(await listPatAllowedScopes(sb));
  const kept: string[] = [];
  const dropped: string[] = [];
  for (const s of scopes) {
    if (allowed.has(s)) kept.push(s);
    else dropped.push(s);
  }
  const { error } = await sb.rpc("update_api_token_scopes", {
    p_id: id,
    p_scopes: kept,
  });
  if (error) throw new Error(errMsg(error, "update_api_token_scopes failed"));
  return { scopes: kept, dropped };
}

/** Per-work-item messages for one task (T#######). Read-only. */
export type TaskMessage = {
  id: string;
  seq: number;
  body: string;
  from_runtime_id: string | null;
  from_label: string | null;
  from_name: string | null;
  urgency: "normal" | "urgent";
  state: "queued" | "delivered" | "acked" | "escalated" | "refused" | "closed";
  channel: "piggyback" | "messenger" | "fresh_run" | null;
  created_at: string;
  delivered_at: string | null;
  delivered_session: string | null;
  acked_at: string | null;
  acked_session: string | null;
  escalation_level: number;
  attempts: number;
  last_error: string | null;
  work_item_id: string | null;
  work_item_short_id: string | null;
  task_id: string;
};

export async function listTaskMessages(
  sb: Sb,
  taskId: string,
  limit = 100,
): Promise<TaskMessage[]> {
  const { data, error } = await sb.rpc("task_messages_list", {
    p_task_id: taskId,
    p_limit: limit,
  });
  if (error) throw new Error(errMsg(error, "task_messages_list failed"));
  const res = (data ?? {}) as { ok?: boolean; messages?: TaskMessage[] };
  return res.messages ?? [];
}
