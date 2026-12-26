/**
 * MCP tools for Tasks / Comments spine (Phase A).
 * Wired into TOOLS via spread in index.ts — keep this file as the SoT for these tools.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { cockpitDeepLink } from "../_shared/cockpitLinks.ts";
import {
  parseReviewerArgs, parseVerifierArgs, verifyReviewerExists, verifyVerifierExists,
} from "./taskVerifier.ts";
import {
  parseEntityLinkArgs, planToLinks, verifyEntitiesExist, taskIdsWithLinks,
} from "./taskEntityLinks.ts";
import { evaluateReadiness, mergeIfReady, notifyTaskPrBlocked, parsePrUrl } from "../_shared/githubMergeGate.ts";
import { CLOSED_UNMERGED_REASON, type LinkedPr, mergeFirstLivePr } from "../_shared/closedPrFallback.ts";
import { fetchPrGateFacts } from "../_shared/githubMergeGate.ts"; // T#######
import { AFTER_SCHEMA, applyAfter, parseAfter, validateAfter } from "./approvalAfter.ts"; // T#######
import { agentStatusWriteRefusal, isAgentCaller } from "../_shared/checkinContract.ts"; // T#######
import { planReviewLoopSubmit } from "../_shared/reviewLoopSubmit.ts"; // T#######
import { gateBlockedEntry, summarizeEvaluation, type GateEvaluation } from "../_shared/prCheckGate.ts"; // T####### / T#######
import {
  decideTaskDedupe,
  findLikelyDuplicateTasks,
  type TaskDedupeDecision,
  type TaskDuplicateHit,
} from "../_shared/taskDedupeGuard.ts";

export type TaskCommentToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
  /** PAT row id (api_tokens.id); null for OAuth callers. Used to resolve the PAT's bound runtime (T#######). */
  patId?: string | null;
  /** T#######: declared actor runtime, validated against ops.agent_runtimes by the dispatcher. */
  actorRuntimeId?: string | null;
};

export type TaskCommentToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: TaskCommentToolCtx) => Promise<unknown>;
};

function ownerOf(ctx: TaskCommentToolCtx): string | null {
  return ctx.patOwnerUserId ?? ctx.authUserId;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** Parses an ISO-8601 timestamp or bare YYYY-MM-DD (noon UTC); null/empty clears it. */
function parseHiddenUntil(v: unknown): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  const raw = String(v).trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return `${raw}T12:00:00.000Z`;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) {
    throw new Error("hidden_until must be YYYY-MM-DD or an ISO-8601 timestamp");
  }
  return d.toISOString();
}

/**
 * T#######: due_date parser. Bare YYYY-MM-DD = end of that day in
 * America/Los_Angeles (23:59:59 local, DST-aware); otherwise any ISO-8601.
 * null/empty clears it; undefined = not supplied.
 */
export function parseDueDate(v: unknown): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  const raw = String(v).trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const [y, m, d] = raw.split("-").map(Number);
    const probe = new Date(Date.UTC(y, m - 1, d, 23, 59, 59));
    if (Number.isNaN(probe.getTime()) || probe.getUTCDate() !== d) {
      throw new Error("due_date must be YYYY-MM-DD or an ISO-8601 timestamp");
    }
    // Offset of LA at that instant: try PDT (-7) then PST (-8).
    for (const off of [7, 8]) {
      const cand = new Date(Date.UTC(y, m - 1, d, 23 + off, 59, 59));
      const hh = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Los_Angeles", hour: "numeric", hour12: false,
      }).format(cand);
      if (Number(hh) % 24 === 23) return cand.toISOString();
    }
    return new Date(Date.UTC(y, m - 1, d, 31, 59, 59)).toISOString();
  }
  const dt = new Date(raw);
  if (Number.isNaN(dt.getTime())) {
    throw new Error("due_date must be YYYY-MM-DD or an ISO-8601 timestamp");
  }
  return dt.toISOString();
}

const DUE_DESC =
  "Due date: YYYY-MM-DD (end of day America/Los_Angeles) or ISO-8601. null clears (task_set_due). " +
  "Every Cockpit task should have one (the operator, 2026-10-09).";

export type UngatedTask = { id: string; short_id: string | null; status: string };
export type CloseUngatedOpts = { prUrlArg: string; evidenceUrl: string; actor: string };

/**
 * T#######: close ONE human_approval_to_close=false task — never mints a
 * task_close_ack. Resolves its linked PR (arg > evidence.pr_url >
 * task_links 'pr' row, the same precedence order the task description
 * names), and either merges it (open + mergeable + every check green, merge
 * commit only) then flips the task to done via task_close_on_pr_merge, or —
 * with no PR at all — closes straight to done via task_complete. A PR that
 * isn't ready yet (conflicts, red/pending checks) leaves the task exactly as
 * it was and reports why, so the caller can surface the blocker instead of
 * silently retrying.
 *
 * T#######: before the merge, self-heal the task↔PR junction row via
 * `task_pr_self_register` ((earlier migration)).
 * `task_close_on_pr_merge` resolves the task BACKWARDS from (repo, pr_number)
 * through `ops.work_item_prs`, which is normally populated by
 * `work_clock_out`'s `result.prs[]` — but the documented checkout contract
 * calls this tool (step 7) BEFORE `work_clock_out` (step 8), so on the first
 * call that junction row usually doesn't exist yet and the lookup silently
 * finds nothing (`no_linked_task`). Registering it here, keyed off the task
 * we already have in hand, makes the close correct regardless of call order.
 * Self-registration is best-effort (never throws) — if it fails, the
 * `closeData.reason` gate below still stops a false "merged_and_closed".
 */
const CLOSED_REASONS = new Set(["closed", "already_closed"]);

/**
 * T#######: normalize the many raw blocked-reason strings this file and
 * `githubMergeGate.ts` produce into the small, stable enum a caller can
 * branch on without memorizing every underlying GitHub/RPC detail. The raw
 * `reason` (and `detail`) stay on the result too — this is additive, never a
 * replacement — but `blocked_reason` is the one field meant to be read
 * mechanically. Anything not in the map passes through unchanged rather than
 * being coerced into "unknown", so a genuinely new reason is still visible
 * and greppable instead of silently bucketed away.
 */
const BLOCKED_REASON_MAP: Record<string, string> = {
  draft: "draft",
  conflicting: "conflicts",
  not_open: "conflicts",
  mergeability_pending: "conflicts",
  no_head_sha: "conflicts",
  checks_red: "checks_red",
  // T####### — CI still running (or a cancelled run superseded by a newer
  // in-flight one): transient, not red. No close-blocked callout.
  checks_pending: "checks_pending",
  checks_not_green: "checks_red",
  no_checks: "checks_red",
  not_ready: "checks_red",
  pr_url_unparseable: "pr_url_unparseable",
  merge_rejected: "merge_failed",
  merge_response_not_merged: "merge_failed",
  github_app_unavailable: "merge_failed",
  waiting_ack: "waiting_ack",
  // T####### — review-loop task in doing/stuck: the refusal names the next step.
  review_submit_needs_pr: "review_submit_needs_pr",
  review_pending: "review_pending",
  // T####### — PR check gate (Reviewer + Tester subtasks) refusals pass through unchanged.
  subtasks_open: "subtasks_open",
  head_sha_mismatch: "head_sha_mismatch",
  gate_not_applied: "gate_not_applied",
  gate_runtime_unresolved: "gate_runtime_unresolved",
  gate_unavailable: "gate_unavailable",
  // T####### — merge-never-before-a-committable-close.
  close_preflight_failed: "close_preflight_failed",
  gate_subtask_no_merge: "gate_subtask_no_merge",
  // T####### — every linked PR was closed without merging; nothing shipped.
  no_merged_pr: "no_merged_pr",
  // T####### — agent-cancelled check on a PR task, and a non-code task whose PR touches code.
  subtasks_cancelled: "subtasks_cancelled",
  non_code_task_code_pr: "non_code_task_code_pr",
};

export function normalizeBlockedReason(reason: string | undefined): string {
  if (!reason) return "unknown";
  if (reason.startsWith("close_rpc_")) return "close_rpc_mismatch";
  if (reason.startsWith("pr_fetch_failed_")) return "merge_failed";
  return BLOCKED_REASON_MAP[reason] ?? reason;
}

export async function closeUngatedTask(
  ctx: TaskCommentToolCtx,
  task: UngatedTask,
  opts: CloseUngatedOpts,
): Promise<Record<string, unknown>> {
  const base = { task_id: task.id, short_id: task.short_id };

  let prUrl = opts.prUrlArg || opts.evidenceUrl;
  if (!prUrl) {
    const { data: link } = await ctx.serviceSb
      .from("task_links")
      .select("link_id")
      .eq("task_id", task.id)
      .eq("link_type", "pr")
      .order("link_id", { ascending: false }) // task_links has no created_at (T#######)
      .limit(1)
      .maybeSingle();
    const linkId = (link as { link_id?: string } | null)?.link_id;
    if (linkId) prUrl = String(linkId).trim();
  }

  if (!prUrl) {
    const { data, error } = await ctx.serviceSb.rpc("task_complete", {
      p_task_id: task.id,
      p_actor: opts.actor || "mcp:task_request_close",
      p_result: null,
    });
    if (error) throw error;
    return { ...base, mode: "direct_close", task: data };
  }

  // T####### (merge aea849fb): never merge before the DB has proven the close flip
  // would commit, and never merge on behalf of a pr-check-gate step subtask — its
  // PR binding points at the PARENT's PR. Runs before the link upsert and the
  // self-register so a gate subtask never acquires a binding to the parent's PR.
  {
    const { data: pre, error: preErr } = await ctx.serviceSb.rpc("task_close_preflight", { p_task_id: task.id });
    const preRow = (pre ?? null) as { ok?: boolean; reason?: string; detail?: unknown; gate_role?: string | null; already_closed?: boolean } | null;
    if (preErr || !preRow) {
      return {
        ...base,
        mode: "blocked",
        reason: "close_preflight_failed",
        detail: preErr?.message ?? "preflight returned nothing",
        pr_url: prUrl,
      };
    }
    if (preRow.gate_role) {
      return {
        ...base,
        mode: "blocked",
        reason: "gate_subtask_no_merge",
        detail: `pr-check-gate '${preRow.gate_role}' step subtask: never merges a PR (the PR belongs to the parent task). Close '${preRow.gate_role}' via task_pr_check_complete.`,
        pr_url: prUrl,
      };
    }
    if (!preRow.ok && !preRow.already_closed) {
      return {
        ...base,
        mode: "blocked",
        reason: "close_preflight_failed",
        detail: preRow.detail ?? preRow.reason,
        pr_url: prUrl,
      };
    }
  }

  // Record the link even if the merge below doesn't succeed yet, so the PR
  // stays visible on the task (same audit trail the old with-PR branch wrote
  // unconditionally via task_links).
  await ctx.serviceSb
    .from("task_links")
    .upsert({ task_id: task.id, link_type: "pr", link_id: prUrl }, { onConflict: "task_id,link_type,link_id", ignoreDuplicates: true })
    .then(
      () => {},
      () => {}, // best-effort — a missing unique constraint must never block the close attempt
    );

  const parsed = parsePrUrl(prUrl);
  if (!parsed) {
    // T#######: an unparseable PR link on an ungated task is a real snag a
    // human needs to fix (bad data, not a transient GitHub race) — callout.
    await notifyTaskPrBlocked(ctx.serviceSb, {
      taskId: task.id,
      reason: "pr_url_unparseable",
      prUrl,
      actor: opts.actor || "mcp:task_request_close",
    });
    return { ...base, mode: "blocked", reason: "pr_url_unparseable", pr_url: prUrl };
  }

  // Self-heal the junction row the close lookup below depends on — see the
  // T####### note on this function. Best-effort: a failure here must not
  // abort the close attempt, since the binding may already exist from an
  // earlier work_clock_out/work_register_pr call.
  let prBinding: Record<string, unknown> | null = null;
  try {
    const { data, error } = await ctx.serviceSb.rpc("task_pr_self_register", {
      p_task_id: task.id,
      p_pr_url: prUrl,
      p_registered_by: opts.actor || "mcp:task_request_close",
    });
    if (error) throw error;
    prBinding = data as Record<string, unknown>;
  } catch (e) {
    prBinding = { ok: false, reason: "self_register_threw", detail: String((e as Error)?.message ?? e) };
  }

  let outcome = await mergeIfReady(parsed.repo, parsed.number);
  // The PR the task is actually closed on. Starts as the one we were pointed at.
  let target = parsed;
  let targetUrl = prUrl;
  let skippedClosed: string[] = [];

  // T#######: the PR we were pointed at was closed WITHOUT merging (an abandoned
  // attempt). Skip it and try the task's other linked PRs — a merged one closes
  // the task, an open one must be ready (unchanged), and if none is left nothing
  // ever shipped, so the task is not closed (no_merged_pr). See closedPrFallback.ts.
  if (!outcome.merged && outcome.reason === CLOSED_UNMERGED_REASON) {
    const { data: linkRows, error: linkErr } = await ctx.serviceSb
      .from("task_prs_v")
      .select("repo_full_name, pr_number, pr_state")
      .eq("task_id", task.id);
    if (linkErr) {
      // Can't see the task's other PRs — stay blocked (falls into the generic branch below).
      outcome = { merged: false, reason: "merge_failed", detail: `task_prs_load_failed: ${linkErr.message}` };
    } else {
      const linked: LinkedPr[] = ((linkRows ?? []) as Array<{ repo_full_name: string; pr_number: number; pr_state: string | null }>)
        .map((r) => ({ repo: r.repo_full_name, number: r.pr_number, pr_state: r.pr_state }));
      const fb = await mergeFirstLivePr({ repo: parsed.repo, number: parsed.number }, linked, mergeIfReady);
      skippedClosed = fb.skipped.map((p) => `https://github.com/${p.repo}/pull/${p.number}`);
      if (fb.kind === "no_merged_pr") {
        const detail = `every linked PR was closed without merging (${fb.skipped.map((p) => `${p.repo}#${p.number}`).join(", ")}), so nothing shipped`;
        await notifyTaskPrBlocked(ctx.serviceSb, {
          taskId: task.id,
          reason: "no_merged_pr",
          repo: parsed.repo,
          prNumber: parsed.number,
          prUrl,
          detail,
          actor: opts.actor || "mcp:task_request_close",
        });
        return { ...base, mode: "blocked", reason: "no_merged_pr", detail, pr_url: prUrl, skipped_closed_prs: skippedClosed, pr_binding: prBinding };
      }
      target = { repo: fb.pr.repo.toLowerCase(), number: fb.pr.number };
      targetUrl = `https://github.com/${fb.pr.repo}/pull/${fb.pr.number}`;
      outcome = fb.kind === "merged"
        ? { merged: true, sha: fb.sha, headSha: fb.headSha }
        : { merged: false, reason: fb.reason, detail: fb.detail };
    }
  }

  if (!outcome.merged) {
    // T#######: report the block as a Cockpit callout — notifyTaskPrBlocked
    // itself skips transient reasons (mergeability_pending/no_head_sha) and
    // dedupes 6h per task, so a normal agent retry loop doesn't spam the operator.
    await notifyTaskPrBlocked(ctx.serviceSb, {
      taskId: task.id,
      reason: outcome.reason,
      repo: target.repo,
      prNumber: target.number,
      prUrl: targetUrl,
      detail: "detail" in outcome ? outcome.detail : undefined,
      actor: opts.actor || "mcp:task_request_close",
    });
    return {
      ...base,
      mode: "blocked",
      reason: outcome.reason,
      detail: "detail" in outcome ? outcome.detail : undefined,
      pr_url: targetUrl,
      pr_binding: prBinding,
    };
  }

  const { data: closeData, error: closeErr } = await ctx.serviceSb.rpc("task_close_on_pr_merge", {
    p_repo: target.repo,
    p_pr_number: target.number,
    p_actor: opts.actor || "mcp:task_request_close",
  });
  if (closeErr) throw closeErr;

  // T####### (acceptance criterion 2): the PR merged, but that is not the
  // same fact as the task having actually flipped to done. Only report
  // merged_and_closed when task_close_on_pr_merge's own reason says so —
  // anything else (no_linked_task, unexpected_status_no_action, race_lost,
  // lookup_failed, unexpected_error, human_approval_to_close) is a mismatch
  // the caller must be able to see and act on, not a masked success.
  const closeReason = (closeData as { reason?: string } | null)?.reason;
  if (!CLOSED_REASONS.has(String(closeReason))) {
    // T#######: the PR merged but the task didn't actually flip — this is
    // never transient (it means the task/PR binding or status disagrees with
    // what this call expected), so it always warrants a callout.
    await notifyTaskPrBlocked(ctx.serviceSb, {
      taskId: task.id,
      reason: `close_rpc_${closeReason ?? "unknown"}`,
      repo: target.repo,
      prNumber: target.number,
      prUrl: targetUrl,
      detail: JSON.stringify(closeData).slice(0, 500),
      actor: opts.actor || "mcp:task_request_close",
    });
    return {
      ...base,
      mode: "blocked",
      reason: `close_rpc_${closeReason ?? "unknown"}`,
      detail: closeData,
      pr_url: targetUrl,
      merge_sha: outcome.sha,
      pr_binding: prBinding,
    };
  }

  return { ...base, mode: "merged_and_closed", pr_url: targetUrl, merge_sha: outcome.sha, close: closeData };
}

/**
 * T####### — evaluate the PR check gate for one build task. FAIL CLOSED: the subtasks are
 * minted by the live 'pr-check-gate' workflow trigger (migration 20261106170100), never by
 * this tool; an RPC error (migration not deployed), an unresolved runtime, or a missing
 * subtask set comes back as a blocked evaluation, never as "no gate".
 */
async function evaluatePrGate(
  ctx: TaskCommentToolCtx,
  taskId: string,
  prUrlHint: string,
): Promise<GateEvaluation> {
  let prUrl = prUrlHint;
  if (!prUrl) {
    const { data: link } = await ctx.serviceSb
      .from("task_links")
      .select("link_id")
      .eq("task_id", taskId)
      .eq("link_type", "pr")
      // task_links has NO created_at column (PK task_id, link_type, link_id) — ordering by it
      // made PostgREST error and the link was silently dropped (T####### / T#######).
      .order("link_id", { ascending: false })
      .limit(1)
      .maybeSingle();
    prUrl = String((link as { link_id?: string } | null)?.link_id ?? "").trim();
  }
  if (!prUrl) {
    // PR registered on the task's work item (work_register_pr / work_clock_out) rather than linked.
    const { data: ctxRow } = await ctx.serviceSb.rpc("task_pr_gate_context", { p_task_id: taskId });
    prUrl = String((ctxRow as { pr_url?: string | null } | null)?.pr_url ?? "").trim();
  }
  const parsed = prUrl ? parsePrUrl(prUrl) : null;

  // T#######: read the PR from GitHub (head, merged, merge SHA, full file list) and record it
  // BEFORE step 1 is submitted. A docs-only PR auto-passes its Reviewer/Tester checks inside the RPC
  // (Tester first), so submitting step 1 below releases nothing and dispatches nobody.
  let headSha: string | null = null;
  if (parsed) {
    const facts = await fetchPrGateFacts(parsed.repo, parsed.number);
    if (facts.ok) {
      headSha = facts.head_sha;
      const { error: recErr } = await ctx.serviceSb.rpc("task_pr_gate_record_pr", {
        p_task_id: taskId,
        p_facts: facts,
      });
      if (recErr) console.warn(`[task_pr_gate_record_pr] ${taskId}: ${recErr.message}`); // gate still evaluates fail-closed
    }
    if (!headSha) {
      // PR-dependent checks (current head SHA) run ONLY when a PR is linked.
      const readiness = await evaluateReadiness(parsed.repo, parsed.number);
      headSha = readiness.headSha ?? null;
    }
  }

  // The close request IS the "work submitted" signal: complete the gate's step 1 so Reviewer's check
  // is released. Idempotent; a failure here leaves step 1 open => the evaluation below refuses.
  await ctx.serviceSb.rpc("task_pr_gate_submit", { p_task_id: taskId, p_pr_url: prUrl || null });

  const { data, error } = await ctx.serviceSb.rpc("task_pr_gate_evaluate", {
    p_task_id: taskId,
    p_current_head_sha: headSha,
    p_check_sha: true,
  });
  if (error || !data || typeof data !== "object") {
    return {
      has_gate: true,
      ok: false,
      blocked_reason: "gate_unavailable",
      detail: `task_pr_gate_evaluate failed: ${String(error?.message ?? "no result")}`,
      subtasks: [],
    };
  }
  const ev = data as GateEvaluation;
  if (ev.has_gate && ev.blocked_reason === "head_sha_mismatch" && headSha) {
    // A push landed after the checks passed (or a check failed on an older head): re-open them.
    const { error: reopenErr } = await ctx.serviceSb.rpc("task_pr_gate_reopen", {
      p_task_id: taskId,
      p_current_head_sha: headSha,
    });
    if (reopenErr) ev.detail = `${ev.detail ?? ""} (reopen failed: ${reopenErr.message})`.trim();
  }
  return ev;
}

/** Best-effort: list the subtask results on the parent task_close_ack card the operator approves. */
async function annotateCloseAckWithGate(
  ctx: TaskCommentToolCtx,
  approval: unknown,
  summaries: Map<string, string>,
): Promise<void> {
  if (summaries.size === 0) return;
  const id = (approval as { id?: string } | null)?.id;
  if (!id) return;
  const line = [...summaries.values()].join(" | ");
  try {
    const { data: row } = await ctx.serviceSb.from("approvals").select("summary, metadata").eq("id", id).maybeSingle();
    const r = row as { summary?: string | null; metadata?: Record<string, unknown> | null } | null;
    await ctx.serviceSb
      .from("approvals")
      .update({
        summary: `${r?.summary ?? ""}${r?.summary ? "\n" : ""}PR checks: ${line}`,
        metadata: { ...(r?.metadata ?? {}), pr_gate: line },
      })
      .eq("id", id);
  } catch {
    // never block the close-ack on cosmetics
  }
}

/** Resolve the runtime a PAT is bound to (api_tokens.metadata.runtime_id); null when unbound. */
export async function patRuntimeId(ctx: TaskCommentToolCtx): Promise<string | null> {
  if (!ctx.patId) return null;
  const { data } = await ctx.serviceSb.from("api_tokens").select("metadata").eq("id", ctx.patId).maybeSingle();
  const v = (data as { metadata?: { runtime_id?: unknown } } | null)?.metadata?.runtime_id;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/**
 * T####### (the operator, 2026-09-22): "We will always submit for auto merge (routine)
 * unless human review is requested on the tasks. Any agent creating a tasks
 * should ask."
 *
 * The checkbox stays the SOLE gate (T#######) — nothing here reads prose to
 * decide anything. This only WARNS when a task's body claims human gating
 * while `human_approval_to_close` is false, which is the exact contradiction
 * that shipped on eight CB Cockpit tasks on 2026-09-22 (T#######-T#######).
 * Under the operator's rule the FLAG was right on all of them and the prose was wrong,
 * so the warning points at the prose, never at the flag.
 *
 * Never blocks, never auto-flips: an agent must not infer gating from text.
 */
const HUMAN_GATE_PROSE = /human-gated|no silent merge|human-merge|human merged|human review required/i;

function gateProseWarning(
  description: string | null,
  humanApprovalToClose: boolean,
): string | null {
  if (humanApprovalToClose) return null;
  if (!description || !HUMAN_GATE_PROSE.test(description)) return null;
  return (
    "description claims human gating but human_approval_to_close=false. " +
    "Per the operator 2026-09-22 the default IS auto-merge (routine), so the prose is " +
    "probably the stale half — drop it. If human review really is wanted on " +
    "this task, pass human_approval_to_close: true instead. Task created as-is; " +
    "the checkbox remains the sole gate (T#######)."
  );
}

const DEDUPE_SCHEMA = {
    allow_duplicate: {
      type: "boolean",
      default: false,
      description:
        "Set true together with duplicate_reason to create or promote anyway when a strong title match (similarity >= 0.85) already exists on this desk.",
    },
    duplicate_reason: {
      type: "string",
      description:
        "Why this is not the existing task. Required when allow_duplicate is true. A near match (similarity >= 0.50 and < 0.85) warns and still proceeds without this.",
    },
};

async function defaultDeskId(sb: SupabaseClient): Promise<string | null> {
  const { data, error } = await sb
    .from("app_settings")
    .select("value")
    .eq("key", "default_project_id")
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  const value = (data as { value?: string | null } | null)?.value;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function dedupeArgs(args: Record<string, unknown>): { allowDuplicate: boolean; duplicateReason: string } {
  return {
    allowDuplicate: args.allow_duplicate === true,
    duplicateReason: str(args.duplicate_reason),
  };
}

function blockedDuplicate(decision: TaskDedupeDecision) {
  return {
    ok: false,
    blocked: true,
    error: "duplicate_task",
    verdict: decision.verdict,
    message: decision.message,
    duplicates: decision.duplicates,
  };
}

/** Applies an optional due_date after a status-transition RPC succeeded. */
async function applyDue(ctx: TaskCommentToolCtx, task: unknown, dueDate: string | null | undefined) {
  if (dueDate === undefined) return task;
  const { data, error } = await ctx.serviceSb.rpc("task_set_due", {
    p_task_id: (task as { id: string }).id,
    p_due_date: dueDate,
    p_actor: ownerOf(ctx),
  });
  if (error) throw error;
  return data;
}

/** Resolve a task uuid or short_id (T#######) to its uuid. */
async function resolveTaskId(sb: SupabaseClient, raw: string): Promise<string> {
  const t = raw.trim();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t)) return t.toLowerCase();
  const { data, error } = await sb.from("tasks").select("id").eq("short_id", t.toUpperCase()).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error(`task ${t} not found`);
  return (data as { id: string }).id;
}

/** Shared body of task_review_verdict / task_move_to_verify (T#######; T#######). */
async function runReviewVerdict(
  sb: SupabaseClient,
  args: Record<string, unknown>,
  verdict: string,
  requireStatus?: string,
): Promise<Record<string, unknown>> {
  const taskId = await resolveTaskId(sb, String(args.task_id ?? ""));
  if (requireStatus) {
    const { data, error } = await sb.from("tasks").select("status").eq("id", taskId).single();
    if (error) throw error;
    if ((data as { status: string }).status !== requireStatus) {
      return { ok: false, error: "wrong_status", status: (data as { status: string }).status,
        detail: `task_move_to_verify (deprecated) applies to tasks in ${requireStatus}` };
    }
  }
  const { data, error } = await sb.rpc("task_review_verdict", {
    p_task_id: taskId,
    p_verdict: verdict,
    p_note: typeof args.note === "string" && args.note.trim() ? args.note : null,
    p_actor_type: typeof args.actor_type === "string" ? args.actor_type : null,
    p_actor_id: typeof args.actor_id === "string" && args.actor_id.trim() ? args.actor_id.trim() : null,
  });
  if (error) throw error;
  return (data ?? { ok: false, error: "empty_result" }) as Record<string, unknown>;
}

export const TASK_COMMENT_TOOLS: Record<string, TaskCommentToolDef> = {
  task_create: {
    scopes: ["tasks:write"],
    description:
      "Create a backlog task (project_id defaults to app_settings.default_project_id / cb-ops). Cannot create in todo/done. " +
      "DECIDE human_approval_to_close DELIBERATELY — do not coast on the false default (the operator, 2026-09-22, T#######): " +
      "the fleet always submits PRs for auto-merge (label `routine`) UNLESS human review is requested on the task, " +
      "and any agent creating a task should ASK whether human review is wanted rather than assume. " +
      "false (default) = agent self-closes and its PR auto-merges on green; true = the PR is human-merged and a close-ack card is minted. " +
      "Set human_approval_to_close=true at create for any task whose PR/output touches prod, migrations, or external sends (T#######); if you forgot, raise it later with task_set_close_gate (raise-only for agents). " +
      "Writing 'human-gated' in the description does NOT gate anything — only the flag does; the call returns a warning when the two disagree. " +
      "Before insert, searches the same desk for likely-duplicate tasks (title and description; open tasks, plus done tasks from the last 30 days). " +
      "A near match (similarity >= 0.50) returns warnings and duplicates and still creates. " +
      "A strong match (similarity >= 0.85) blocks until allow_duplicate=true and duplicate_reason are both set.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        description: { type: "string" },
        assignee_type: { type: "string", enum: ["user", "agent_runtime"] },
        assignee_id: { type: "string" },
        domain: { type: "string", default: "shared", description: "Domain code, validated against public.domains (catalog-driven; an unknown code is rejected by the RPC)." },
        project_id: { type: "string" },
        human_approval_to_close: {
          type: "boolean",
          default: false,
          description:
            "Is human review requested on this task? false (default) = the PR is submitted for auto-merge (label `routine`) " +
            "and the agent closes the task itself; true = the operator merges the PR and a task_close_ack card is minted. " +
            "Set it from an explicit answer, not from the default — ask whoever requested the work (the operator, 2026-09-22, T#######). " +
            "This flag is the SOLE gate (T#######); description prose never gates.",
        },
        priority: { type: "integer", minimum: 1, maximum: 5, default: 3 },
        tag_slugs: { type: "array", items: { type: "string" } },
        links: {
          type: "array",
          items: {
            type: "object",
            properties: { link_type: { type: "string" }, link_id: { type: "string" } },
          },
        },
        due_date: { type: "string", description: DUE_DESC },
        account_id: { type: "string", description: "Linked account uuid (task_links 'account'; shown on the task in Cockpit)." },
        deal_id: { type: "string", description: "Linked deal uuid." },
        campaign_id: { type: "string", description: "Linked campaign uuid." },
        contact_ids: { type: "array", items: { type: "string" }, description: "Linked contact uuids." },
        related_entities: {
          type: "array",
          description: "Generic form of the entity link fields: [{entity_type: account|contact|deal|campaign, entity_id}]. Typed fields win on conflict.",
          items: { type: "object", properties: { entity_type: { type: "string" }, entity_id: { type: "string" } } },
        },
        verifier: {
          type: "object",
          description: "Optional QA runtime (stored as verifier) {type: agent_runtime|user, id: uuid} (T#######; T#######: QA runs before review). Alternative: verifier_type + verifier_id.",
          properties: { type: { type: "string", enum: ["agent_runtime", "user"] }, id: { type: "string" } },
        },
        verifier_type: { type: "string", enum: ["agent_runtime", "user"] },
        verifier_id: { type: "string" },
        reviewer: {
          type: "object",
          description: "Optional task reviewer {type: agent_runtime|user, id: uuid} (T#######). Alternative: reviewer_type + reviewer_id.",
          properties: { type: { type: "string", enum: ["agent_runtime", "user"] }, id: { type: "string" } },
        },
        reviewer_type: { type: "string", enum: ["agent_runtime", "user"] },
        reviewer_id: { type: "string" },
        hidden_until: {
          type: "string",
          description:
            "Hide this task from the default task_list/board load until this date (YYYY-MM-DD or " +
            "ISO-8601). Any transition into todo/doing/review/stuck clears it automatically " +
            "(T#######) — set this on future-dated backlog work instead of leaving it on the board.",
        },
        ...DEDUPE_SCHEMA,
      },
      required: ["title", "assignee_type", "assignee_id"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth" };
      const description = ctx.args.description != null ? String(ctx.args.description) : null;
      const humanApprovalToClose = Boolean(ctx.args.human_approval_to_close);
      const warning = gateProseWarning(description, humanApprovalToClose);
      const hiddenUntil = parseHiddenUntil(ctx.args.hidden_until);
      const dueDate = parseDueDate(ctx.args.due_date);
      const linkPlan = parseEntityLinkArgs(ctx.args);
      await verifyEntitiesExist(ctx.serviceSb, linkPlan);
      const verifierPlan = parseVerifierArgs(ctx.args);
      await verifyVerifierExists(ctx.serviceSb, verifierPlan);
      const reviewerPlan = parseReviewerArgs(ctx.args);
      await verifyReviewerExists(ctx.serviceSb, reviewerPlan);
      const allLinks = [
        ...(Array.isArray(ctx.args.links) ? (ctx.args.links as { link_type: string; link_id: string }[]) : []),
        ...planToLinks(linkPlan),
      ];
      const desk = str(ctx.args.project_id) || await defaultDeskId(ctx.serviceSb);
      const dupes = await findLikelyDuplicateTasks(ctx.serviceSb, {
        query: str(ctx.args.title),
        projectId: desk,
        ownerUserId: owner,
      });
      const dedupe = decideTaskDedupe(dupes, dedupeArgs(ctx.args));
      if (dedupe.action === "block") return blockedDuplicate(dedupe);
      const { data, error } = await ctx.serviceSb.rpc("task_create", {
        p_title: str(ctx.args.title),
        p_assignee_type: str(ctx.args.assignee_type),
        p_assignee_id: str(ctx.args.assignee_id),
        p_domain: str(ctx.args.domain) || "shared",
        p_owner_user_id: owner,
        p_description: description,
        p_project_id: str(ctx.args.project_id) || null,
        p_human_approval_to_close: humanApprovalToClose,
        p_priority: ctx.args.priority != null ? Number(ctx.args.priority) : 3,
        p_created_by: owner,
        p_tag_slugs: Array.isArray(ctx.args.tag_slugs) ? ctx.args.tag_slugs : null,
        p_links: allLinks.length ? allLinks : null,
      });
      if (error) throw error;
      let task = data;
      if ((verifierPlan && verifierPlan.verifier_id) || (reviewerPlan && reviewerPlan.reviewer_id)) {
        const rolePatch = {
          ...(verifierPlan && verifierPlan.verifier_id ? verifierPlan : {}),
          ...(reviewerPlan && reviewerPlan.reviewer_id ? reviewerPlan : {}),
        };
        const { data: withV, error: vErr } = await ctx.serviceSb
          .from("tasks").update(rolePatch).eq("id", (data as { id: string }).id).select("*").single();
        if (vErr) throw vErr;
        task = withV;
      }
      if (dueDate) {
        const { data: due, error: dueErr } = await ctx.serviceSb.rpc("task_set_due", {
          p_task_id: (data as { id: string }).id,
          p_due_date: dueDate,
          p_actor: owner,
        });
        if (dueErr) throw dueErr;
        task = due;
      }
      if (hiddenUntil) {
        const { data: hidden, error: hideErr } = await ctx.serviceSb.rpc("task_hide", {
          p_task_id: (data as { id: string }).id,
          p_hidden_until: hiddenUntil,
          p_actor: owner,
        });
        if (hideErr) throw hideErr;
        task = hidden;
      }
      const taskWithUrl = {
        ...(task as Record<string, unknown>),
        url: cockpitDeepLink("tasks", (task as { id: string }).id),
      };
      const warnings = [
        ...(warning ? [warning] : []),
        ...(dueDate ? [] : ["no due_date set — every Cockpit task should have one (the operator, 2026-10-09). Set it with task_set_due."]),
        ...dedupe.warnings,
      ];
      const created = warnings.length
        ? { ok: true, task: taskWithUrl, warnings }
        : { ok: true, task: taskWithUrl };
      return dedupe.duplicates.length ? { ...created, duplicates: dedupe.duplicates } : created;
    },
  },

  task_list: {
    scopes: ["tasks:read"],
    description: "List tasks with optional domain/status/assignee/project filters.",
    inputSchema: {
      type: "object",
      properties: {
        domain: { type: "string" },
        status: { type: "string" },
        assignee_type: { type: "string" },
        assignee_id: { type: "string" },
        project_id: { type: "string" },
        limit: { type: "integer", default: 100 },
        account_id: { type: "string", description: "Only tasks linked to this account (task_links, T#######)." },
        deal_id: { type: "string", description: "Only tasks linked to this deal." },
        contact_id: { type: "string", description: "Only tasks linked to this contact." },
        campaign_id: { type: "string", description: "Only tasks linked to this campaign." },
        missing_due_date: {
          type: "boolean",
          default: false,
          description: "Only tasks with no due_date (T#######). Open tasks only unless status is given.",
        },
        due_before: { type: "string", description: "Only tasks due at/before this date (YYYY-MM-DD EOD PT or ISO-8601)." },
        due_after: { type: "string", description: "Only tasks due at/after this date (YYYY-MM-DD EOD PT or ISO-8601)." },
        include_hidden: {
          type: "boolean",
          default: false,
          description:
            "Include tasks whose hidden_until is still in the future (T#######). Default false — " +
            "a hidden backlog task does not silently disappear from cb-main, it's just excluded " +
            "from the default list the way archived tasks are.",
        },
      },
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth" };
      const limit = ctx.args.limit != null ? Number(ctx.args.limit) : 100;
      const missing = Boolean(ctx.args.missing_due_date);
      const dueBefore = parseDueDate(ctx.args.due_before) ?? null;
      const dueAfter = parseDueDate(ctx.args.due_after) ?? null;
      const status = str(ctx.args.status);
      const linkIds = await taskIdsWithLinks(ctx.serviceSb, {
        account_id: str(ctx.args.account_id) || undefined,
        deal_id: str(ctx.args.deal_id) || undefined,
        contact_id: str(ctx.args.contact_id) || undefined,
        campaign_id: str(ctx.args.campaign_id) || undefined,
      });
      const dueFiltered = missing || !!dueBefore || !!dueAfter || linkIds !== null;
      const { data, error } = await ctx.serviceSb.rpc("task_list", {
        p_owner_user_id: owner,
        p_domain: str(ctx.args.domain) || null,
        p_status: str(ctx.args.status) || null,
        p_assignee_type: str(ctx.args.assignee_type) || null,
        p_assignee_id: str(ctx.args.assignee_id) || null,
        p_project_id: str(ctx.args.project_id) || null,
        p_limit: dueFiltered ? 1000 : limit,
        p_include_hidden: Boolean(ctx.args.include_hidden),
      });
      if (error) throw error;
      let rows = (data ?? []) as Record<string, unknown>[];
      if (linkIds) rows = rows.filter((t) => linkIds.has(t.id as string));
      if (dueFiltered) {
        rows = rows.filter((t) => {
          if (!missing && !dueBefore && !dueAfter) return true;
          const due = t.due_date ? new Date(String(t.due_date)).getTime() : null;
          if (missing) {
            if (due !== null) return false;
            if (!status && ["done", "cancelled"].includes(String(t.status))) return false;
            return true;
          }
          if (due === null) return false;
          if (dueBefore && due > new Date(dueBefore).getTime()) return false;
          if (dueAfter && due < new Date(dueAfter).getTime()) return false;
          return true;
        }).slice(0, limit);
      }
      // T#######: surface readiness (unmet_deps / blocked_by / predecessor_stuck) per task.
      const ids = rows.map((t) => t.id as string);
      const readiness = new Map<string, Record<string, unknown>>();
      if (ids.length > 0) {
        const { data: ready, error: readyErr } = await ctx.serviceSb.rpc("task_readiness_get", {
          p_task_ids: ids,
        });
        if (readyErr) throw readyErr;
        for (const r of (ready ?? []) as Record<string, unknown>[]) readiness.set(r.id as string, r);
      }
      const tasks = rows.map((t: Record<string, unknown>) => {
        const r = readiness.get(t.id as string);
        return {
          ...t,
          unmet_deps: r?.unmet_deps ?? 0,
          blocked_by: r?.blocked_by ?? [],
          predecessor_stuck: r?.predecessor_stuck ?? false,
          url: cockpitDeepLink("tasks", t.id as string),
        };
      });
      return { ok: true, tasks, count: tasks.length };
    },
  },

  task_set_due: {
    scopes: ["tasks:write"],
    description:
      "Set or clear a task's due_date (T#######). YYYY-MM-DD = end of day America/Los_Angeles; or ISO-8601. Omit/null clears.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        due_date: { type: ["string", "null"], description: DUE_DESC },
        actor: { type: "string" },
      },
      required: ["task_id"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      const dueDate = parseDueDate(ctx.args.due_date) ?? null;
      const { data, error } = await ctx.serviceSb.rpc("task_set_due", {
        p_task_id: str(ctx.args.task_id),
        p_due_date: dueDate,
        p_actor: str(ctx.args.actor) || owner,
      });
      if (error) throw error;
      return { ok: true, task: data };
    },
  },

  task_hide: {
    scopes: ["tasks:write"],
    description:
      "Hide/unhide a task by setting tasks.hidden_until (T#######). Pass hidden_until to hide " +
      "(YYYY-MM-DD or ISO-8601); omit or pass null to unhide. Any subsequent transition into " +
      "todo/doing/review/stuck clears it automatically regardless of how it was set.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        hidden_until: {
          type: ["string", "null"],
          description: "ISO-8601 or YYYY-MM-DD to hide until; null/omit to unhide now.",
        },
        actor: { type: "string" },
      },
      required: ["task_id"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      const hiddenUntil = parseHiddenUntil(ctx.args.hidden_until) ?? null;
      const { data, error } = await ctx.serviceSb.rpc("task_hide", {
        p_task_id: str(ctx.args.task_id),
        p_hidden_until: hiddenUntil,
        p_actor: str(ctx.args.actor) || owner,
      });
      if (error) throw error;
      return { ok: true, task: data };
    },
  },

  task_claim: {
    scopes: ["tasks:write"],
    description: "CAS-claim up to N todo tasks for an agent_runtime assignee (SKIP LOCKED).",
    inputSchema: {
      type: "object",
      properties: {
        assignee_id: { type: "string", description: "ops.agent_runtimes.id" },
        claimed_by: { type: "string" },
        limit: { type: "integer", default: 1, minimum: 1, maximum: 50 },
      },
      required: ["assignee_id"],
    },
    async run(ctx) {
      const { data, error } = await ctx.serviceSb.rpc("task_claim", {
        p_assignee_id: str(ctx.args.assignee_id),
        // T#######: same T####### rule as task_claim_work_item / task_pickup —
        // the validated actor runtime is the claimant, never free text first.
        p_claimed_by: ctx.actorRuntimeId || str(ctx.args.claimed_by) || null,
        p_limit: ctx.args.limit != null ? Number(ctx.args.limit) : 1,
      });
      if (error) throw error;
      return { ok: true, tasks: data ?? [], count: (data ?? []).length };
    },
  },

  task_claim_work_item: {
    scopes: ["tasks:write"],
    description:
      "Claim EXACTLY the one task ticket a dispatched work_item references — the work-item-scoped counterpart to task_claim. Works for every task ticket kind (T#######): a build ticket (kind task; ref = the task id) moves its todo task to doing and stamps tasks.work_item_id; a QA or review ticket (kind task-qa / task-review; the task is in source_ref; a legacy open task-fix ticket also works) is claimed and the task status is left to Cockpit. No limit: unlike task_claim (which claims up to N todo tasks for a runtime and can claim an unrelated task on a busy runtime), this claims only the ticket the caller was actually dispatched for. Raises loudly (never a silent no-op), with nothing changed, if the work_item doesn't exist or references no task, the task doesn't exist, a build ticket's task isn't in status todo, the work item is already done or superseded, the task is done/cancelled, or another claimant holds the work item on a live lease. Use this — not task_claim — when you were dispatched with a specific work_item_id (e.g. the cockpit-builder-drain loop).",
    inputSchema: {
      type: "object",
      properties: {
        work_item_id: { type: "string", description: "ops.work_items.id — the dispatched unit's id" },
        claimed_by: { type: "string" },
        claim_nonce: {
          type: "string",
          description: "Optional one-time claim nonce (T####### P1). When present, delegates to task_pickup and returns {task, claim}.",
        },
      },
      required: ["work_item_id"],
    },
    async run(ctx) {
      const nonce = str(ctx.args.claim_nonce);
      if (nonce) {
        const { data: picked, error: pErr } = await ctx.serviceSb.rpc("task_pickup", {
          p_work_item_id: str(ctx.args.work_item_id),
          // T####### F-1: same T####### rule as the non-nonce branch — the
          // validated actor runtime is the claimant, never free text first.
          p_claimed_by: ctx.actorRuntimeId || str(ctx.args.claimed_by) || null,
          p_claim_nonce: nonce,
        });
        if (pErr) throw pErr;
        const pk = (picked ?? {}) as Record<string, unknown>;
        return { ok: true, task: pk.task ?? null, claim: pk.claim ?? null };
      }
      const { data, error } = await ctx.serviceSb.rpc("task_claim_work_item", {
        p_work_item_id: str(ctx.args.work_item_id),
        // T#######: a declared runtime is the claimant (a uuid, not free text).
        p_claimed_by: ctx.actorRuntimeId || str(ctx.args.claimed_by) || null,
      });
      if (error) throw error;
      return { ok: true, task: data };
    },
  },

  task_complete: {
    scopes: ["tasks:write"],
    description:
      "HUMAN/Cockpit use only (T#######): agents use work_item_checkin. Complete a backlog|todo|doing|stuck|review task (fails with close_gated if human_approval_to_close — use task_request_close, which also works from review). May release dependents to todo.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        result: { type: "object" },
        actor: { type: "string" },
      },
      required: ["task_id"],
    },
    async run(ctx) {
      if (isAgentCaller({ patId: ctx.patId, actorRuntimeId: ctx.actorRuntimeId, boundRuntimeId: await patRuntimeId(ctx) })) {
        return agentStatusWriteRefusal("task_complete");
      }
      const { data, error } = await ctx.serviceSb.rpc("task_complete", {
        p_task_id: str(ctx.args.task_id),
        p_actor: str(ctx.args.actor) || null,
        p_result: ctx.args.result ?? null,
      });
      if (error) {
        const msg = String(error.message ?? error);
        if (msg.includes("close_gated")) {
          return { ok: false, error: "close_gated", message: msg };
        }
        throw error;
      }
      return { ok: true, task: data };
    },
  },

  task_stuck: {
    scopes: ["tasks:write"],
    description:
      "HUMAN/Cockpit use only (T#######): agents use work_item_checkin. Agents get {ok:false, error:'use_work_item_checkin'} and the RPC is not called. Check in with outcome `blocked`. " +
      "Humans keep: mark task stuck + Cockpit notification (Slack escalation via cb-escalation).",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        reason: { type: "string" },
        actor: { type: "string" },
      },
      required: ["task_id", "reason"],
    },
    async run(ctx) {
      if (isAgentCaller({ patId: ctx.patId, actorRuntimeId: ctx.actorRuntimeId, boundRuntimeId: await patRuntimeId(ctx) })) {
        return agentStatusWriteRefusal("task_stuck");
      }
      const { data, error } = await ctx.serviceSb.rpc("task_stuck", {
        p_task_id: str(ctx.args.task_id),
        p_reason: str(ctx.args.reason),
        p_actor: str(ctx.args.actor) || null,
      });
      if (error) throw error;
      return { ok: true, task: data };
    },
  },

  task_escalate: {
    scopes: ["tasks:write"],
    description:
      "HUMAN/Cockpit use only (T#######): agents use work_item_checkin. Human escalation path (T#######). Creates exactly one " +
      "CoS-assigned escalation subtask (todo), blocks the parent on it and marks the parent stuck. A second call " +
      "while an escalation is open returns the existing escalation (created:false). Never self-close, never " +
      "reroute, never ping the operator directly. When the CoS closes the escalation, the parent returns to the status it had (backlog stays backlog) with the " +
      "resolution as a comment and re-dispatches the assignee. kind: blocked | decision | access | scope. " +
      "ask must be the specific question or unblock needed.",
    inputSchema: {
      type: "object",
      properties: {
        parent_task_id: { type: "string", description: "The task you are working: uuid or short_id (e.g. T#######)." },
        kind: { type: "string", enum: ["blocked", "decision", "access", "scope"] },
        ask: { type: "string", description: "The specific question / unblock the CoS must answer." },
        context: { type: "string", description: "Optional supporting context (what you tried, links)." },
        actor: { type: "string" },
      },
      required: ["parent_task_id", "kind", "ask"],
    },
    async run(ctx) {
      if (isAgentCaller({ patId: ctx.patId, actorRuntimeId: ctx.actorRuntimeId, boundRuntimeId: await patRuntimeId(ctx) })) {
        return agentStatusWriteRefusal("task_escalate");
      }
      const parentId = await resolveTaskId(ctx.serviceSb, str(ctx.args.parent_task_id));
      const { data, error } = await ctx.serviceSb.rpc("task_escalate", {
        p_parent_task_id: parentId,
        p_kind: str(ctx.args.kind),
        p_ask: str(ctx.args.ask),
        p_context: str(ctx.args.context) || null,
        p_actor: str(ctx.args.actor) || null,
        p_actor_runtime_id: ctx.actorRuntimeId ?? null,
      });
      if (error) {
        const msg = String(error.message ?? error);
        const known: Array<[string, string]> = [
          ["kind must be", "invalid_kind"],
          ["ask required", "ask_required"],
          ["escalation_cos_runtime_unset", "escalation_cos_runtime_unset"],
          ["escalation_cos_runtime_unknown", "escalation_cos_runtime_unknown"],
          ["cannot escalate an escalation", "cannot_escalate_escalation"],
          ["only backlog, todo, doing or stuck", "status_not_escalatable"],
          ["escalate the step/occurrence", "parent_type_not_escalatable"],
          ["cos_self_escalation", "cos_self_escalation"],
          ["not found", "parent_not_found"],
        ];
        for (const [needle, code] of known) {
          if (msg.includes(needle)) return { ok: false, error: code, message: msg };
        }
        throw error;
      }
      const out = (data ?? {}) as Record<string, unknown>;
      const esc = out.escalation as { id?: string } | null | undefined;
      return esc?.id ? { ...out, url: cockpitDeepLink("tasks", esc.id) } : out;
    },
  },

  task_escalation_resolve: {
    scopes: ["tasks:write"],
    description:
      "HUMAN/Cockpit use only (T#######): agents use work_item_checkin. CoS-only close of an escalation (T#######). A resolution note is required (else escalation_resolution_required). " +
      "Closing returns the parent to the status it had before stuck (backlog stays backlog; unmet predecessors park it approved-waiting) with the note as a comment. CoS runtime only. " +
      "outcome: resolved (default) | reassigned | split | parent_cancelled. To raise to the operator instead, use " +
      "approval_create linked to the escalation and leave the escalation open.",
    inputSchema: {
      type: "object",
      properties: {
        escalation_id: { type: "string", description: "Escalation task uuid or short_id." },
        resolution: { type: "string", description: "Required resolution note, posted to the parent." },
        outcome: { type: "string", enum: ["resolved", "reassigned", "split", "parent_cancelled"], default: "resolved" },
        actor: { type: "string" },
      },
      required: ["escalation_id", "resolution"],
    },
    async run(ctx) {
      if (isAgentCaller({ patId: ctx.patId, actorRuntimeId: ctx.actorRuntimeId, boundRuntimeId: await patRuntimeId(ctx) })) {
        return agentStatusWriteRefusal("task_escalation_resolve");
      }
      const escId = await resolveTaskId(ctx.serviceSb, str(ctx.args.escalation_id));
      const { data, error } = await ctx.serviceSb.rpc("task_escalation_resolve", {
        p_escalation_id: escId,
        p_resolution: str(ctx.args.resolution),
        p_outcome: str(ctx.args.outcome) || "resolved",
        p_actor: str(ctx.args.actor) || null,
        p_actor_runtime_id: ctx.actorRuntimeId ?? null,
      });
      if (error) {
        const msg = String(error.message ?? error);
        if (msg.includes("escalation_resolve_cos_only")) {
          return { ok: false, error: "escalation_resolve_cos_only", message: msg };
        }
        if (msg.includes("escalation_resolution_required")) {
          return { ok: false, error: "escalation_resolution_required", message: msg };
        }
        if (msg.includes("outcome must be")) return { ok: false, error: "invalid_outcome", message: msg };
        if (msg.includes("is not an escalation")) return { ok: false, error: "not_an_escalation", message: msg };
        if (msg.includes("is already")) return { ok: false, error: "already_closed", message: msg };
        throw error;
      }
      return data;
    },
  },

  task_review_verdict: {
    scopes: ["tasks:write"],
    description:
      "HUMAN/Cockpit use only (T#######): agents use work_item_checkin. QA/review loop verdict (T#######; T#######: QA runs BEFORE review). For a task in `qa` (the QA runtime, " +
      "tasks.verifier_*) or `review` (reviewer): verdict=pass moves qa→review when a reviewer is set; the LAST " +
      "gate's pass stays put and mints the close-ack card on a gated task. A task submitted before QA moved ahead of review (in review, QA runtime set, no QA pass) hands on to qa on its review pass. verdict=bounce (note REQUIRED) sets the " +
      "task back to todo (original assignee kept; the normal todo dispatch wakes it; findings go on the task's work item brief; resubmit goes back through QA), posts the note as a task comment, pings the assignee's " +
      "runtime over the Agent Bus (with its saved session url) and raises a Cockpit notification. The actor must " +
      "be the task's QA runtime/reviewer — " +
      "pass actor_type (agent_runtime|user) + actor_id (your runtime id); the assignee can never check its own work.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string", description: "Task uuid or short_id (e.g. T#######)." },
        verdict: { type: "string", enum: ["pass", "bounce"] },
        note: { type: "string", description: "Required for bounce; recommended for pass." },
        actor_type: { type: "string", enum: ["agent_runtime", "user"] },
        actor_id: { type: "string", description: "uuid of the acting runtime (agent_runtime) or user." },
      },
      required: ["task_id", "verdict", "actor_type", "actor_id"],
    },
    async run(ctx) {
      if (isAgentCaller({ patId: ctx.patId, actorRuntimeId: ctx.actorRuntimeId, boundRuntimeId: await patRuntimeId(ctx) })) {
        return agentStatusWriteRefusal("task_review_verdict");
      }
      return await runReviewVerdict(ctx.serviceSb, ctx.args, str(ctx.args.verdict));
    },
  },

  task_move_to_verify: {
    scopes: ["tasks:write"],
    description:
      "HUMAN/Cockpit use only (T#######): agents use work_item_checkin. DEPRECATED (T#######): the `verify` stage is now `qa` and runs BEFORE review. Kept one release as an " +
      "alias of task_review_verdict(verdict=pass) for a task in `qa` — the QA runtime passes it on to review " +
      "(or mints the close card when no reviewer is set). Refuses any other status. Prefer task_review_verdict.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string", description: "Task uuid or short_id." },
        note: { type: "string" },
        actor_type: { type: "string", enum: ["agent_runtime", "user"] },
        actor_id: { type: "string", description: "uuid of the QA runtime/user." },
      },
      required: ["task_id", "actor_type", "actor_id"],
    },
    async run(ctx) {
      if (isAgentCaller({ patId: ctx.patId, actorRuntimeId: ctx.actorRuntimeId, boundRuntimeId: await patRuntimeId(ctx) })) {
        return agentStatusWriteRefusal("task_move_to_verify");
      }
      return await runReviewVerdict(ctx.serviceSb, ctx.args, "pass", "qa");
    },
  },

  task_start: {
    scopes: ["tasks:write"],
    description:
      "HUMAN/Cockpit use only (T#######): agents use work_item_checkin. CAS todo→doing so a human (or the operator from Cockpit) can progress a task without waiting on agent claim.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        actor: { type: "string" },
      },
      required: ["task_id"],
    },
    async run(ctx) {
      if (isAgentCaller({ patId: ctx.patId, actorRuntimeId: ctx.actorRuntimeId, boundRuntimeId: await patRuntimeId(ctx) })) {
        return agentStatusWriteRefusal("task_start");
      }
      const { data, error } = await ctx.serviceSb.rpc("task_start", {
        p_task_id: str(ctx.args.task_id),
        p_actor: str(ctx.args.actor) || null,
      });
      if (error) throw error;
      return { ok: true, task: data };
    },
  },

  task_resume: {
    scopes: ["tasks:write"],
    description:
      "CAS stuck→todo for one or more tasks. Dependency-aware: refuses when require_predecessor_done edges are still unmet. Re-dispatch rides trg_tasks_dispatch_on_todo.",
    inputSchema: {
      type: "object",
      properties: {
        task_ids: { type: "array", items: { type: "string" } },
        note: { type: "string" },
        actor: { type: "string" },
      },
      required: ["task_ids"],
    },
    async run(ctx) {
      const ids = Array.isArray(ctx.args.task_ids) ? ctx.args.task_ids.map(String) : [];
      if (!ids.length) return { ok: false, error: "invalid_arguments", message: "task_ids required" };
      const { data, error } = await ctx.serviceSb.rpc("task_resume", {
        p_task_ids: ids,
        p_note: str(ctx.args.note) || null,
        p_actor: str(ctx.args.actor) || "mcp",
      });
      if (error) throw error;
      return { ok: true, ...(data as Record<string, unknown>) };
    },
  },

  task_demote: {
    scopes: ["tasks:write"],
    description:
      "CAS todo→backlog (defer). Clears dormant pending work items. Refuses if the linked work item is claimed/running.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        note: { type: "string" },
        actor: { type: "string" },
        due_date: { type: "string", description: DUE_DESC },
      },
      required: ["task_id"],
    },
    async run(ctx) {
      const dueDate = parseDueDate(ctx.args.due_date);
      const { data, error } = await ctx.serviceSb.rpc("task_demote", {
        p_task_id: str(ctx.args.task_id),
        p_note: str(ctx.args.note) || null,
        p_actor: str(ctx.args.actor) || "mcp",
      });
      if (error) throw error;
      return { ok: true, task: await applyDue(ctx, data, dueDate) };
    },
  },

  task_reopen: {
    scopes: ["tasks:write"],
    description:
      "CAS done|cancelled|review→backlog|todo|doing|stuck (review→review rejected). Clears completed_at/archived; todo re-arms work item for dispatch.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        to_status: {
          type: "string",
          enum: ["backlog", "todo", "doing", "review", "stuck"],
        },
        note: { type: "string" },
        actor: { type: "string" },
        due_date: { type: "string", description: DUE_DESC },
      },
      required: ["task_id", "to_status"],
    },
    async run(ctx) {
      const dueDate = parseDueDate(ctx.args.due_date);
      const { data, error } = await ctx.serviceSb.rpc("task_reopen", {
        p_task_id: str(ctx.args.task_id),
        p_to_status: str(ctx.args.to_status),
        p_note: str(ctx.args.note) || null,
        p_actor: str(ctx.args.actor) || "mcp",
      });
      if (error) throw error;
      return { ok: true, task: await applyDue(ctx, data, dueDate) };
    },
  },

  task_cancel: {
    scopes: ["tasks:write"],
    description:
      "Direct, ungated CAS to cancelled from backlog|todo|doing|review|stuck (T#######, task_cancel RPC). Never sets status='todo', so it never re-fires dispatch. Auto-rejects any pending task_close_ack/task_promote approval on the task. `reason` is REQUIRED at this MCP-tool level (an MCP caller must always say why it's cancelling), even though the underlying SQL function's p_reason has a DEFAULT NULL for other/legacy callers. Use task_reopen to bring a cancelled task back.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        reason: { type: "string" },
        actor: { type: "string" },
      },
      required: ["task_id", "reason"],
    },
    async run(ctx) {
      const { data, error } = await ctx.serviceSb.rpc("task_cancel", {
        p_task_id: str(ctx.args.task_id),
        p_reason: str(ctx.args.reason),
        p_actor: str(ctx.args.actor) || "mcp",
      });
      if (error) {
        const msg = String(error.message ?? error);
        if (msg.includes("already terminal")) {
          return { ok: false, error: "already_terminal", message: msg };
        }
        if (msg.includes("unsupported status")) {
          return { ok: false, error: "unsupported_status", message: msg };
        }
        if (msg.includes("cas_miss")) {
          return { ok: false, error: "cas_miss", message: msg };
        }
        throw error;
      }
      return { ok: true, task: data };
    },
  },

  task_request_promote: {
    scopes: ["tasks:write"],
    description:
      "Open Approvals task_promote with task_ids[]. the operator approve → backlog→todo (DB trigger). " +
      "Before the card is minted, each task is matched against other open tasks on the same desk " +
      "(title and description; done tasks from the last 30 days count). A near match warns and still " +
      "opens the card, which lists the matches. A strong match (similarity >= 0.85) blocks until " +
      "allow_duplicate=true and duplicate_reason are both set.",
    inputSchema: {
      type: "object",
      properties: {
        task_ids: { type: "array", items: { type: "string" } },
        note: { type: "string" },
        domain: { type: "string", default: "shared" },
        requested_by: { type: "string" },
        ...AFTER_SCHEMA,
        ...DEDUPE_SCHEMA,
      },
      required: ["task_ids"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth" };
      let after: string[] | null;
      try {
        after = parseAfter(ctx.args);
      } catch (e) {
        return { ok: false, error: "bad_after", message: String((e as Error).message ?? e) };
      }
      const ids = Array.isArray(ctx.args.task_ids) ? ctx.args.task_ids.map(String) : [];
      if (ids.length === 0) return { ok: false, error: "task_ids required" };
      const { data: taskRows, error: loadErr } = await ctx.serviceSb
        .from("tasks")
        .select("id, title, project_id, owner_user_id, short_id")
        .in("id", ids);
      if (loadErr) throw loadErr;
      const rows = (taskRows ?? []) as Array<{
        id: string;
        title: string | null;
        project_id: string | null;
        owner_user_id: string | null;
        short_id: string | null;
      }>;
      const hits: TaskDuplicateHit[] = [];
      for (const row of rows) {
        const found = await findLikelyDuplicateTasks(ctx.serviceSb, {
          query: row.title ?? "",
          projectId: row.project_id,
          ownerUserId: row.owner_user_id,
          excludeIds: [row.id],
        });
        hits.push(...found.map((h) => ({
          ...h,
          for_task_id: row.id,
          for_short_id: row.short_id,
        })));
      }
      const dedupe = decideTaskDedupe(hits, dedupeArgs(ctx.args));
      if (dedupe.action === "block") return blockedDuplicate(dedupe);
      if (after) {
        // T#######: validate before any promote card exists (a card may not wait on its own task).
        try {
          await validateAfter(ctx.serviceSb, after, ids);
        } catch (e) {
          return { ok: false, error: "bad_after", message: String((e as Error).message ?? e) };
        }
      }
      const { data, error } = await ctx.serviceSb.rpc("task_request_promote", {
        p_task_ids: ids,
        p_note: str(ctx.args.note) || null,
        p_domain: str(ctx.args.domain) || "shared",
        p_owner_user_id: owner,
        p_requested_by: str(ctx.args.requested_by) || "mcp",
      });
      if (error) throw error;
      let afterResult: { added: unknown[]; skipped_existing: number } | undefined;
      const promoted = (Array.isArray(data) ? data : data ? [data] : []) as Array<{ id?: string }>;
      const promoteIds = promoted.map((a) => a?.id).filter((x): x is string => typeof x === "string");
      if (after && promoteIds.length) {
        // T#######: same edges on every task_promote card this call opened; any failure
        // deletes all of them (applyAfter rolls back rollbackIds).
        for (const aid of promoteIds) {
          afterResult = await applyAfter(ctx.serviceSb, ctx.serviceSb, aid, after, {
            requireMerged: ctx.args.after_require_merged === true,
            actor: "actor:mcp",
            actorRuntimeId: ctx.actorRuntimeId ?? null,
            rollbackIds: promoteIds,
          });
        }
      }
      const extra = afterResult ? { after: afterResult } : {};
      return dedupe.duplicates.length
        ? { ok: true, approval: data, ...extra, warnings: dedupe.warnings, duplicates: dedupe.duplicates }
        : { ok: true, approval: data, ...extra };
    },
  },

  task_request_close: {
    // Deliberately still tasks:write ONLY (never add work:write here): hasScopes
    // is an ALL-of check (mcpScopes.ts), and every existing caller of this tool
    // across every lane holds tasks:write but many hold no work:* scope at all.
    // The work_item_id clock-out below calls the work_clock_out RPC directly via
    // the service-role client, the same way closeUngatedTask already calls
    // task_complete's RPC without re-checking tasks:write — an internal
    // orchestration step, not a second gated tool surface.
    scopes: ["tasks:write"],
    description:
      "HUMAN/Cockpit use only (T#######): agents use work_item_checkin. Agent callers get use_work_item_checkin. Human close-out call (T####### — folds work_clock_out into this tool so agents stop " +
      "sequencing two calls for the happy path). Reads each task's human_approval_to_close (T#######, the operator " +
      "2026-09-11: the checkbox is SoT for both the card and the merge gate). true: opens Approvals " +
      "task_close_ack (with pr_url, flips doing→review first; the operator approves → done/review). false: NO close_ack " +
      "is minted. A linked PR (task_links 'pr' row, evidence.pr_url, or the pr_url arg) self-registers its " +
      "task↔PR binding (T####### — safe to call this before work_clock_out ran, and now this tool's own " +
      "work_item_id clock-out below makes that ordering question moot for the happy path) then is merged " +
      "synchronously when it is open, mergeable, and every check on its head SHA is green (merge commit only " +
      "— never squash, same rule as auto-merge-routine.yml); the task then flips straight to done. No PR at " +
      "all → closes straight to done via task_complete. " +
      "STRICT SUCCESS CONTRACT: the top-level `ok` is true ONLY when every task in task_ids actually reached " +
      "review or done — never true with a nested failure. Anything else (PR not ready, or the merge succeeded " +
      "but the task didn't actually flip — a `close_rpc_*` reason — or a gated task that wasn't in `doing` to " +
      "begin with) comes back as `ok:false` with a `blocked[]` entry per stuck task, each carrying a normalized " +
      "`blocked_reason` (draft | conflicts | checks_red | checks_pending | waiting_ack | pr_url_unparseable | merge_failed | " +
      "close_rpc_mismatch | review_submit_needs_pr | review_pending) alongside the raw `reason`/`detail` for debugging. Fix the PR (or wait on the human " +
      "ack) and call again. (T#######) A gated task with a reviewer/QA runtime that is in doing/stuck and is called " +
      "WITHOUT pr_url is re-submitted to the review loop with its own linked PR (doing → qa|review); with no linked " +
      "PR it is blocked as review_submit_needs_pr, naming the next step — or pass no_pr=true with a note summarising the work to submit it with no PR (T####### #4). Never fall back to task_complete, which skips the merge/ack path entirely. " +
      "OPTIONAL work_item_id + work_result: pass the SAME work_item_id you claimed with work_clock_in (requires " +
      "EXACTLY one task_id — one work item closes one task) and this call clocks it out to `done` internally, " +
      "carrying work_result as work_clock_out's result payload (prs[], pr_url, commit_sha, session_url, " +
      "log_path, ...) — but ONLY when every task closed (ok:true). When blocked, the work item is left " +
      "untouched (still claimed) so the lease survives your retry — this call never clocks out a work item " +
      "whose task didn't actually close, which is the exact WI-done/task-doing split that stranded T#######/ " +
      "T#######/T#######/T#######. work_clock_out itself still exists and still works standalone for lanes " +
      "that don't close a task (or that want the two calls kept separate) — this is the happy-path shortcut, " +
      "not a replacement for the tool.",
    inputSchema: {
      type: "object",
      properties: {
        task_ids: { type: "array", items: { type: "string" } },
        note: { type: "string" },
        domain: { type: "string", default: "shared" },
        evidence: { type: "object" },
        requested_by: { type: "string" },
        pr_url: {
          type: "string",
          description:
            "Optional. The linked PR url. Gated task (human_approval_to_close=true): evidence-gates the doing→review transition, same as before. Ungated task (=false): the PR this call tries to merge before closing the task to done.",
        },
        no_pr: {
          type: "boolean",
          description:
            "T####### #4. Gated review-loop task (QA runtime/reviewer set) in doing|stuck that produced no code and has no linked PR: " +
            "true submits it to the loop (doing|stuck → qa|review) with `note` as the work summary (min 10 chars), instead of " +
            "blocking as review_submit_needs_pr. Refused when the task has a linked PR. Gated tasks outside the loop already get the close card with no PR.",
        },
        work_item_id: {
          type: "string",
          description:
            "Optional. The ops.work_items.id from work_clock_in for this SAME piece of work. Requires " +
            "task_ids to have exactly one id. On success (ok:true) this call clocks the work item out to " +
            "'done' internally, carrying work_result as the terminal result payload — no separate " +
            "work_clock_out call needed. On a blocked outcome the work item is left untouched so its lease " +
            "survives your retry.",
        },
        work_result: {
          type: "object",
          description:
            "Optional, only used with work_item_id. Forwarded verbatim as work_clock_out's result payload " +
            "(prs: [{repo, pr_number, pr_url, branch, role, commit_sha}], pr_url as the primary alias, " +
            "commit_sha, session_url, log_path, ...).",
        },
      },
      required: ["task_ids"],
    },
    async run(ctx) {
      if (isAgentCaller({ patId: ctx.patId, actorRuntimeId: ctx.actorRuntimeId, boundRuntimeId: await patRuntimeId(ctx) })) {
        return agentStatusWriteRefusal("task_request_close");
      }
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth" };
      const ids = Array.isArray(ctx.args.task_ids) ? ctx.args.task_ids.map(String) : [];
      if (ids.length === 0) return { ok: false, error: "task_ids required" };

      const note = str(ctx.args.note) || null;
      const domain = str(ctx.args.domain) || "shared";
      const requestedBy = str(ctx.args.requested_by) || "mcp";
      const evidence = (ctx.args.evidence ?? null) as { pr_url?: unknown } | null;
      const prUrlArg = ctx.args.pr_url != null ? String(ctx.args.pr_url).trim() : "";
      const workItemId = str(ctx.args.work_item_id);
      const workResult = (ctx.args.work_result && typeof ctx.args.work_result === "object" && !Array.isArray(ctx.args.work_result))
        ? (ctx.args.work_result as Record<string, unknown>)
        : null;

      if (workItemId && ids.length !== 1) {
        return {
          ok: false,
          error: "invalid_arguments",
          message: "work_item_id requires exactly one task_id — it clocks out the ONE work item this close-out completes",
        };
      }

      const { data: taskRows, error: taskErr } = await ctx.serviceSb
        .from("tasks")
        .select("id, short_id, status, human_approval_to_close, reviewer_id, verifier_id")
        .in("id", ids);
      if (taskErr) throw taskErr;
      const rows = (taskRows ?? []) as Array<{
        id: string;
        short_id: string | null;
        status: string;
        human_approval_to_close: boolean;
        reviewer_id: string | null;
        verifier_id: string | null;
      }>;
      if (rows.length === 0) return { ok: false, error: "no_matching_tasks" };

      const results: Record<string, unknown>[] = [];

      // T####### — PR check gate. A build task with a PR carries three subtasks
      // (Build + PR, Reviewer tests-and-conflicts, Tester qa-testing). The parent
      // refuses to close (no card, no merge) until every subtask is done AND the
      // SHAs Reviewer/Tester recorded match the PR's CURRENT head SHA.
      const gateCleared: typeof rows = [];
      const gateSummaries = new Map<string, string>();
      for (const row of rows) {
        const ev = await evaluatePrGate(ctx, row.id, prUrlArg || (typeof evidence?.pr_url === "string" ? evidence.pr_url.trim() : ""));
        if (ev.has_gate && !ev.ok) {
          results.push(gateBlockedEntry(row, ev));
        } else {
          gateCleared.push(row);
          if (ev.has_gate) gateSummaries.set(row.id, summarizeEvaluation(ev));
        }
      }

      const gatedIds = gateCleared.filter((r) => r.human_approval_to_close).map((r) => r.id);
      const ungated = gateCleared.filter((r) => !r.human_approval_to_close);

      // Gated tasks: exactly the pre-T####### behavior, one shared approval
      // across the whole gated subset (same as before this tool branched) —
      // except a task that was NOT in 'doing' (e.g. a replay against a task
      // already in 'review', still awaiting the operator's ack) no longer raises: it
      // is reported as a normal blocked outcome (`waiting_ack`) so a caller
      // that only checks `ok`/`blocked` never has to catch an exception to
      // learn "nothing new happened, still waiting on the human".
      // T####### (T####### deadlock): a gated review-loop task in doing/stuck called
      // WITHOUT a pr_url used to hit the DB's `review_pending` raise — while the reviewer's
      // verdict was refused because the task wasn't in review. Re-submit it with its own
      // linked PR (doing|stuck -> qa|review, no card), or report the exact next step.
      let gatedPrUrl = prUrlArg;
      let resubmitted: { pr_url: string; submit_to: string } | null = null;
      let loopBlocked: Record<string, unknown> | null = null;
      let noPrSubmitted: Record<string, unknown> | null = null;
      if (gatedIds.length === 1) {
        const row = gateCleared.find((r) => r.id === gatedIds[0])!;
        const evidenceUrl = typeof evidence?.pr_url === "string" ? evidence.pr_url.trim() : "";
        let linkedPrUrl: string | null = null;
        if (!prUrlArg && !evidenceUrl && (row.reviewer_id || row.verifier_id) &&
            (row.status === "doing" || row.status === "stuck")) {
          const { data: link } = await ctx.serviceSb
            .from("task_links")
            .select("link_id")
            .eq("task_id", row.id)
            .eq("link_type", "pr")
            .order("link_id", { ascending: false }) // task_links has no created_at (T#######)
            .limit(1)
            .maybeSingle();
          linkedPrUrl = (link as { link_id?: string } | null)?.link_id ?? null;
        }
        const plan = planReviewLoopSubmit({ task: row, shortId: row.short_id, prUrlArg, evidenceUrl, linkedPrUrl });
        if (plan.action === "submit") {
          gatedPrUrl = plan.pr_url;
          resubmitted = { pr_url: plan.pr_url, submit_to: plan.submit_to };
        } else if (plan.action === "blocked" && ctx.args.no_pr === true) {
          // T####### #4: work with no code (no linked PR) enters the loop with a summary instead.
          const { data: sub, error: subErr } = await ctx.serviceSb.rpc("task_submit_no_pr", {
            p_task_id: row.id,
            p_summary: note ?? "",
            p_actor: requestedBy,
          });
          if (subErr) throw subErr;
          const r = (sub ?? {}) as Record<string, unknown>;
          noPrSubmitted = r.ok === true
            ? { mode: "in_review_loop", task_ids: gatedIds, approval: null, no_pr: true, submitted_to: r.to,
                detail: "submitted to the review loop with no PR (summary recorded in metadata.no_pr_submit); " +
                  "QA / the reviewer check in with evidence {no_pr: true, results}; the close card is minted after every set role passes" }
            : { mode: "blocked", reason: String(r.error ?? "no_pr_submit_failed"), task_ids: gatedIds, detail: r.detail ?? null };
        } else if (plan.action === "blocked") {
          loopBlocked = { mode: "blocked", reason: plan.reason, task_ids: gatedIds, submit_to: plan.submit_to,
            next_step: "task_request_close with pr_url, or no_pr=true with a note summarising the work when there is no code",
            detail: plan.detail };
        }
      }

      if (noPrSubmitted) {
        results.push(noPrSubmitted);
      } else if (loopBlocked) {
        results.push(loopBlocked);
      } else if (gatedIds.length > 0) {
        try {
          const { data, error } = await ctx.serviceSb.rpc("task_request_close", {
            p_task_ids: gatedIds,
            p_note: note,
            p_domain: domain,
            p_owner_user_id: owner,
            p_requested_by: requestedBy,
            p_evidence: evidence,
            p_pr_url: gatedPrUrl || null,
          });
          if (error) throw error;
          await annotateCloseAckWithGate(ctx, data, gateSummaries);
          // T####### / T#######: null = the task has a QA runtime/reviewer, so it went to qa (QA set)
          // or review with NO close-ack; the card is minted by task_review_verdict after every role passes.
          results.push(data == null
            ? { mode: "in_review_loop", task_ids: gatedIds, approval: null,
                ...(resubmitted ? { resubmitted_with_linked_pr: resubmitted.pr_url, submitted_to: resubmitted.submit_to } : {}),
                detail: "submitted to the review loop (QA first when a QA runtime is set, then review); no close-ack until every set role has passed" }
            : { mode: "close_ack", task_ids: gatedIds, approval: data });
        } catch (e) {
          const msg = String((e as Error)?.message ?? e);
          if (/no task in this batch is in status 'doing'/i.test(msg)) {
            results.push({ mode: "blocked", reason: "waiting_ack", task_ids: gatedIds, detail: msg });
          } else if (/review_pending/i.test(msg)) {
            // T#######: a normal blocked outcome (the DB message names the next step), not a throw.
            results.push({ mode: "blocked", reason: "review_pending", task_ids: gatedIds, detail: msg });
          } else {
            throw e;
          }
        }
      }

      // Ungated tasks: no card, ever. Resolve their PR and either merge+close
      // or close directly — never mint a task_close_ack.
      for (const task of ungated) {
        results.push(
          (await closeUngatedTask(ctx, task, {
            prUrlArg,
            evidenceUrl: typeof evidence?.pr_url === "string" ? evidence.pr_url.trim() : "",
            actor: requestedBy,
          })) as Record<string, unknown>,
        );
      }

      const blocked = results
        .filter((r) => r.mode === "blocked")
        .map((r) => ({
          ...r,
          blocked_reason: normalizeBlockedReason(typeof r.reason === "string" ? r.reason : undefined),
        }));
      const allClosed = blocked.length === 0;

      let workItem: Record<string, unknown> | null = null;
      if (workItemId) {
        if (allClosed) {
          const { data: wcoData, error: wcoErr } = await ctx.serviceSb.rpc("work_clock_out", {
            p_work_item_id: workItemId,
            p_status: "done",
            p_result: workResult,
            p_error: null,
            p_owner_user_id: owner,
          });
          if (wcoErr) throw wcoErr;
          workItem = { attempted: true, ...(wcoData as Record<string, unknown>) };
        } else {
          // Never clock out a work item whose task didn't actually close —
          // this is the exact invariant T#######/T#######/T#######/T#######
          // broke (WI done, task stuck doing). The lease stays live so the
          // caller's retry, after fixing the PR, still owns it.
          workItem = { attempted: false, reason: "task_not_closed" };
        }
      }

      return {
        ok: allClosed,
        results,
        ...(blocked.length > 0 ? { blocked } : {}),
        ...(workItemId ? { work_item: workItem } : {}),
      };
    },
  },

  task_pr_check_complete: {
    scopes: ["tasks:write"],
    description:
      "T####### — record a PR check verdict on a Reviewer (tests-and-conflicts) or Tester (qa-testing) subtask. " +
      "The ONLY way to complete those subtasks. Identity: a PAT bound to a runtime (api_tokens.metadata.runtime_id) " +
      "wins; on a shared token with no bound runtime, pass actor_runtime_id = your ops.agent_runtimes id " +
      "(T#######). Either way the runtime must be the role's gate runtime AND the subtask's assignee, else " +
      "role_runtime_mismatch; an unknown runtime is refused (unknown_actor_runtime), a bound token declaring a " +
      "different runtime is refused (actor_token_conflict), and no identity at all is token_not_bound_to_runtime. " +
      "The identity source (token|declared) is recorded on the check and in mcp_audit_log. head_sha (the PR head you tested) is required evidence WHEN the task has a PR " +
      "(the parent refuses to close if it no longer matches the PR head); a task with no PR needs none. " +
      "A passing Tester verdict (last check) automatically " +
      "requests the parent close so the operator gets the one final close card listing every subtask result.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string", description: "The check SUBTASK id (uuid or short_id)." },
        head_sha: { type: "string", description: "PR head SHA the check ran against. REQUIRED when the task has a linked PR; omit for a task with no PR." },
        verdict: { type: "string", enum: ["pass", "fail"], default: "pass" },
        evidence: { type: "object", description: "e.g. { links: [urls], notes: string }" },
        actor: { type: "string" },
        actor_runtime_id: { type: "string", description: "T####### — your ops.agent_runtimes id; must be this check subtask's assignee." },
      },
      required: ["task_id"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth" };
      const idArg = str(ctx.args.task_id);
      let taskId = idArg;
      if (/^T\d+$/i.test(idArg)) {
        const { data } = await ctx.serviceSb.from("tasks").select("id").eq("short_id", idArg.toUpperCase()).maybeSingle();
        taskId = (data as { id?: string } | null)?.id ?? "";
      }
      if (!taskId) return { ok: false, error: "task_not_found" };

      const { data, error } = await ctx.serviceSb.rpc("task_pr_check_complete", {
        p_task_id: taskId,
        p_token_runtime_id: await patRuntimeId(ctx),
        p_head_sha: str(ctx.args.head_sha),
        p_verdict: str(ctx.args.verdict) || "pass",
        p_evidence: (ctx.args.evidence ?? null) as Record<string, unknown> | null,
        p_actor: ctx.actorRuntimeId || str(ctx.args.actor) || "mcp:task_pr_check_complete",
        p_actor_runtime_id: ctx.actorRuntimeId ?? null,
      });
      if (error) throw error;
      const res = data as { ok: boolean; verdict?: string; role?: string; build_task_id?: string | null };
      if (!res.ok || res.verdict !== "pass" || res.role !== "tester" || !res.build_task_id) {
        return res;
      }
      // Last check passed: request the parent close (card minted for the operator, subtask results attached).
      const close = await TASK_COMMENT_TOOLS.task_request_close.run({
        ...ctx,
        args: { task_ids: [res.build_task_id], requested_by: "task_pr_check_complete" },
      });
      return { ...res, parent_close: close };
    },
  },

  task_pr_gate_status: {
    scopes: ["tasks:read"],
    description:
      "T####### — for a pr-check-gate task (the gated task or any of its subtasks): the task, " +
      "its PR url (null when none), the PR's CURRENT head SHA, and the gate evaluation (subtask states + recorded SHAs). " +
      "Check agents call this to know what to test and which SHA to record.",
    inputSchema: {
      type: "object",
      properties: { task_id: { type: "string", description: "Build task or gate subtask id (uuid)." } },
      required: ["task_id"],
    },
    async run(ctx) {
      const taskId = str(ctx.args.task_id);
      const { data: c, error: cErr } = await ctx.serviceSb.rpc("task_pr_gate_context", { p_task_id: taskId });
      if (cErr) throw cErr;
      const context = c as { ok: boolean; build_task_id?: string; pr_url?: string | null };
      if (!context.ok || !context.build_task_id) return context;
      const parsed = context.pr_url ? parsePrUrl(context.pr_url) : null;
      const headSha = parsed ? (await evaluateReadiness(parsed.repo, parsed.number)).headSha ?? null : null;
      const { data: ev, error: evErr } = await ctx.serviceSb.rpc("task_pr_gate_evaluate", {
        p_task_id: context.build_task_id,
        p_current_head_sha: headSha,
        p_check_sha: true,
      });
      if (evErr) throw evErr;
      return { ...context, current_head_sha: headSha, gate: ev };
    },
  },

  task_set_close_gate: {
    scopes: ["tasks:write"],
    description:
      "Set tasks.human_approval_to_close on an existing task (T#######). RAISE-ONLY for agents: any tasks:write caller " +
      "may set value=true (require human review/merge); value=false (lowering an already-true gate) is refused unless " +
      "the caller is an admin/the operator SESSION — PAT/agent callers can never lower it. A reason is mandatory and every real " +
      "change writes a task comment (who, old->new, reason) plus metadata.close_gate_changes. The global default stays false.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string", description: "Task uuid or short_id (e.g. T#######)." },
        value: { type: "boolean", description: "true = human review required; false = admin/the operator session only." },
        reason: { type: "string", description: "Why the gate is changing. Required." },
        actor: { type: "string", description: "Who is changing it (runtime slug / agent name)." },
      },
      required: ["task_id", "value", "reason"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth" };
      if (typeof ctx.args.value !== "boolean") {
        return { ok: false, error: "invalid_value", detail: "value must be a boolean" };
      }
      const reason = str(ctx.args.reason);
      if (!reason) return { ok: false, error: "reason_required" };
      let taskId = str(ctx.args.task_id);
      if (/^T\d+$/i.test(taskId)) {
        const { data, error } = await ctx.serviceSb
          .from("tasks").select("id").eq("short_id", taskId.toUpperCase()).maybeSingle();
        if (error) throw error;
        if (!data) return { ok: false, error: "task_not_found", detail: taskId };
        taskId = (data as { id: string }).id;
      }
      // Lowering is only ever allowed for a non-PAT (session) caller; the RPC re-checks admin.
      const sessionCaller = !ctx.patOwnerUserId && !!ctx.authUserId;
      const { data, error } = await ctx.serviceSb.rpc("task_set_close_gate", {
        p_task_id: taskId,
        p_value: ctx.args.value,
        p_reason: reason,
        p_actor_label: str(ctx.args.actor) || null,
        p_actor_user: owner,
        p_allow_lower: sessionCaller,
      });
      if (error) {
        if ((error as { code?: string }).code === "42501") {
          return { ok: false, error: "forbidden", detail: error.message };
        }
        throw error;
      }
      return data;
    },
  },

  comment_create: {
    scopes: ["comments:write"],
    description: "Create a first-class human comment with related_to links.",
    inputSchema: {
      type: "object",
      properties: {
        body: { type: "string" },
        domain: { type: "string", description: "Domain code, validated against public.domains (catalog-driven; an unknown code is rejected by the RPC)." },
        assignee_runtime_id: { type: "string" },
        related: {
          type: "array",
          items: {
            type: "object",
            properties: { type: { type: "string" }, id: { type: "string" } },
          },
        },
      },
      required: ["body", "domain"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth" };
      const { data, error } = await ctx.serviceSb.rpc("comment_create", {
        p_body: str(ctx.args.body),
        p_domain: str(ctx.args.domain),
        p_author_user_id: owner,
        p_owner_user_id: owner,
        p_assignee_runtime_id: str(ctx.args.assignee_runtime_id) || null,
        p_related: Array.isArray(ctx.args.related) ? ctx.args.related : null,
        // T#######: the validated declared runtime — never read from a raw arg here.
        p_author_runtime_id: ctx.actorRuntimeId ?? null,
      });
      if (error) throw error;
      const comment = {
        ...(data as Record<string, unknown>),
        url: cockpitDeepLink("comments", (data as { id: string }).id),
      };
      return { ok: true, comment };
    },
  },

  comment_list: {
    scopes: ["comments:read"],
    description:
      "List comments for wake drain or entity panels. status defaults to 'unread' — EXCEPT when related_type + " +
      "related_id are given, where it defaults to all statuses (an acknowledged handoff is still history; T####### #8). " +
      "Pass status='all' for every status. related_type is normalized (task/tasks/Task all match) and a task or " +
      "work-item short id (T####### / W#######) is accepted as related_id. Paginate with offset; order 'asc' " +
      "(oldest first, default) or 'desc'. Response carries next_offset when a full page came back.",
    inputSchema: {
      type: "object",
      properties: {
        assignee_runtime_id: { type: "string" },
        status: { type: "string", description: "unread | acknowledged | applied | dismissed | all" },
        domain: { type: "string" },
        related_type: { type: "string", description: "task | work_item | project | deal | account | contact | approval | …" },
        related_id: { type: "string", description: "uuid, or a T…/W… short id for task/work_item" },
        limit: { type: "integer", default: 50, description: "max 200" },
        offset: { type: "integer", default: 0 },
        order: { type: "string", enum: ["asc", "desc"], default: "asc" },
      },
    },
    async run(ctx) {
      const relatedType = str(ctx.args.related_type) || null;
      const relatedId = str(ctx.args.related_id) || null;
      const statusArg = str(ctx.args.status);
      const status = statusArg.toLowerCase() === "all"
        ? null
        : statusArg || (relatedType && relatedId ? null : "unread");
      const limit = Math.max(1, Math.min(ctx.args.limit != null ? Number(ctx.args.limit) || 50 : 50, 200));
      const offset = Math.max(0, ctx.args.offset != null ? Number(ctx.args.offset) || 0 : 0);
      const { data, error } = await ctx.serviceSb.rpc("comment_list", {
        p_assignee_runtime_id: str(ctx.args.assignee_runtime_id) || null,
        p_status: status,
        p_domain: str(ctx.args.domain) || null,
        p_related_type: relatedType,
        p_related_id: relatedId,
        p_limit: limit,
        p_offset: offset,
        p_order: str(ctx.args.order).toLowerCase() === "desc" ? "desc" : "asc",
      });
      if (error) throw error;
      const rows = data ?? [];
      return {
        ok: true,
        comments: rows,
        count: rows.length,
        status_filter: status ?? "all",
        offset,
        next_offset: rows.length === limit ? offset + limit : null,
      };
    },
  },

  comment_ack: {
    scopes: ["comments:write"],
    description: "Mark comment acknowledged.",
    inputSchema: {
      type: "object",
      properties: {
        comment_id: { type: "string" },
        processed_by: { type: "string" },
      },
      required: ["comment_id"],
    },
    async run(ctx) {
      const { data, error } = await ctx.serviceSb.rpc("comment_set_status", {
        p_comment_id: str(ctx.args.comment_id),
        p_status: "acknowledged",
        p_processed_by: str(ctx.args.processed_by) || null,
      });
      if (error) throw error;
      return { ok: true, comment: data };
    },
  },

  comment_applied: {
    scopes: ["comments:write"],
    description: "Mark comment applied (incorporated into work).",
    inputSchema: {
      type: "object",
      properties: {
        comment_id: { type: "string" },
        processed_by: { type: "string" },
      },
      required: ["comment_id"],
    },
    async run(ctx) {
      const { data, error } = await ctx.serviceSb.rpc("comment_set_status", {
        p_comment_id: str(ctx.args.comment_id),
        p_status: "applied",
        p_processed_by: str(ctx.args.processed_by) || null,
      });
      if (error) throw error;
      return { ok: true, comment: data };
    },
  },

  comment_dismiss: {
    scopes: ["comments:write"],
    description: "Dismiss a comment.",
    inputSchema: {
      type: "object",
      properties: {
        comment_id: { type: "string" },
        processed_by: { type: "string" },
      },
      required: ["comment_id"],
    },
    async run(ctx) {
      const { data, error } = await ctx.serviceSb.rpc("comment_set_status", {
        p_comment_id: str(ctx.args.comment_id),
        p_status: "dismissed",
        p_processed_by: str(ctx.args.processed_by) || null,
      });
      if (error) throw error;
      return { ok: true, comment: data };
    },
  },
};
