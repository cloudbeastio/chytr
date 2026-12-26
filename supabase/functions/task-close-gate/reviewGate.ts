/**
 * T####### — the review/verify gate `merge_and_close` checks BEFORE it merges
 * anything.
 *
 * On 2026-11-05 the operator's close-ack approvals merged three PRs into qa (#2394,
 * #2395, #2396) before the reviewer (Reviewer) or verifier (Tester) had passed
 * them; #2394 had failed review. The approve path calls `merge_and_close` with
 * `respect_close_gate: false` — the operator's click authorizes the CLOSE, but it must
 * not skip review. `respect_close_gate: false` does NOT bypass this gate.
 *
 * On a close-gated task (`human_approval_to_close = true`) the merge is
 * refused with 409 `review_pending` unless EVERY applicable check has passed:
 *
 *  1. Named roles — every role the task names in its columns (`verifier_id`
 *     → "qa", `reviewer_id` → "review"; T#######: QA runs first) has passed (T####### loop:
 *     `public.task_review_gate_passed` AND `metadata.review_passes`). The DB
 *     answer is required: if `task_review_gate_passed` errored (dbPassed
 *     null), every named role stays pending with `review_gate_reason:
 *     "review_gate_unavailable"`. `metadata.review_passes` alone never
 *     passes a role — agents can write it through `task_update` (Reviewer,
 *     2026-11-13).
 *  2. PR-check gate (T#######, `public.task_pr_gate_evaluate`) — when the task
 *     has one (`has_gate`), it must be `ok` at the PR's CURRENT head SHA
 *     (Build + Reviewer + Tester all done). → "pr_check".
 *  3. Fail closed (Reviewer, 2026-11-12):
 *     - an unavailable PR-check evaluation (`prGate` null/undefined: RPC
 *       error, not asked) blocks → "pr_check";
 *     - a gated task with NO named role AND no PR-check gate has no review
 *       loop at all and stays blocked → "review_loop" — but ONLY when the
 *       call would actually merge something (the task has at least one
 *       linked PR that is not merged yet, `hasUnmergedPr`). That was exactly
 *       the 11/05 incident class (roles named only in the description,
 *       columns NULL). A task with nothing to merge is a plain close and is
 *       not blocked by review_loop (Reviewer, 2026-11-13: 33 open gated tasks
 *       with no roles, no gate and no PR would otherwise be unclosable).
 *
 * A non-code task with a docs-only PR is cleared by the PR-check gate itself:
 * `task_pr_gate_evaluate` returns `has_gate: true, ok: true` (reason
 * `non_code_docs_only` / `auto_pass_docs_only`, with `auto_pass` facts —
 * T####### / #2497), so it passes check 2 and is never a review_loop.
 *
 * Ungated tasks are unchanged (never blocked here).
 *
 * Pure — no Deno/Supabase imports — so `tests/close-ack-merge-gate.test.mjs`
 * can import it directly.
 */

export type ReviewGateTask = {
  human_approval_to_close: boolean | null;
  reviewer_id: string | null;
  verifier_id: string | null;
  metadata: Record<string, unknown> | null;
};

/** T#######: `qa` (QA runtime = `verifier_id`) runs BEFORE `review`. */
export type ReviewRole = "qa" | "review";

/** What a refusal waits on: a named role, the PR-check gate, or (fail
 * closed) the absence of any review loop on a gated task. */
export type PendingCheck = ReviewRole | "pr_check" | "review_loop" | "final_review";

/** The subset of `public.task_pr_gate_evaluate`'s jsonb the decision reads. */
export type PrCheckGate = {
  has_gate: boolean;
  ok: boolean;
  blocked_reason?: string | null;
  detail?: string | null;
  /** Why an ok gate is ok (e.g. `non_code_docs_only`, `auto_pass_docs_only`,
   * `waived_by_human`) — passed through for the 409 / Cockpit, never read
   * by the decision. */
  reason?: string | null;
  /** Docs-only auto-pass facts (T#######), passed through verbatim. */
  auto_pass?: unknown;
};

/** Why the named-role check refused when the DB could not answer. */
export type ReviewGateReason = "review_gate_unavailable";

export type ReviewGateOptions = {
  /** The task has at least one linked PR that is not merged yet, i.e. this
   * call would merge something. Defaults to true (fail closed). */
  hasUnmergedPr?: boolean;
};

/** T####### M8: `task_final_review_state` when final_review.mode is active (off = omit). */
export type FinalReviewGate = {
  required: boolean;
  satisfied: boolean;
};

export type ReviewGateDecision =
  | { blocked: false; required: ReviewRole[]; pr_gate?: PrCheckGate | null }
  | {
    blocked: true;
    required: ReviewRole[];
    pending: PendingCheck[];
    pr_gate?: PrCheckGate | null;
    /** Why the PR-check gate refused, when "pr_check" is pending. */
    pr_gate_reason?: string;
    /** Set when the named roles are pending because `task_review_gate_passed`
     * could not answer (fail closed). */
    review_gate_reason?: ReviewGateReason;
  };

/** Roles the task's own `metadata.review_passes` marks as passed. Reset by
 * `task_request_close` on every resubmit and by every bounce. A legacy
 * `verify` key (pre-T#######) counts as `qa`. */
export function passedRoles(metadata: Record<string, unknown> | null | undefined): Set<ReviewRole> {
  const out = new Set<ReviewRole>();
  const add = (k: unknown) => {
    if (k === "review") out.add("review");
    else if (k === "qa" || k === "verify") out.add("qa");
  };
  const raw = metadata?.review_passes;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const k of Object.keys(raw)) add(k);
  } else if (Array.isArray(raw)) {
    for (const k of raw) add(k);
  }
  return out;
}

/** Normalize whatever the RPC returned into a PrCheckGate, or null when it
 * is not a usable evaluation (null → treated as unavailable → fail closed). */
export function asPrCheckGate(raw: unknown): PrCheckGate | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.has_gate !== "boolean" || typeof r.ok !== "boolean") return null;
  const out: PrCheckGate = {
    has_gate: r.has_gate,
    ok: r.ok,
    blocked_reason: typeof r.blocked_reason === "string" ? r.blocked_reason : null,
    detail: typeof r.detail === "string" ? r.detail : null,
  };
  if (typeof r.reason === "string") out.reason = r.reason;
  if (r.auto_pass !== undefined && r.auto_pass !== null) out.auto_pass = r.auto_pass;
  return out;
}

/**
 * @param dbPassed the answer of `public.task_review_gate_passed(task_id)`, or
 *   `null` when it failed / was not asked. The named-role check fails closed:
 *   a role is passed only when `metadata.review_passes` marks it AND the DB
 *   does not say "not passed". `null` with a named role blocks every named
 *   role (`review_gate_unavailable`); `false` never lets a role pass.
 * @param prGate the `task_pr_gate_evaluate` result at the PR's current head
 *   SHA. `null`/`undefined` = not available → a gated task is blocked.
 * @param opts.hasUnmergedPr whether this call would merge anything; the
 *   review_loop block applies only then. Defaults to true (fail closed).
 */
export function reviewGateDecision(
  task: ReviewGateTask,
  dbPassed: boolean | null,
  prGate?: PrCheckGate | null,
  opts: ReviewGateOptions = {},
  finalReview?: FinalReviewGate | null,
): ReviewGateDecision {
  const hasUnmergedPr = opts.hasUnmergedPr ?? true;
  const required: ReviewRole[] = [];
  if (task.verifier_id) required.push("qa");
  if (task.reviewer_id) required.push("review");
  if (!task.human_approval_to_close) return { blocked: false, required, pr_gate: prGate ?? null };

  const pending: PendingCheck[] = [];

  if (finalReview?.required && !finalReview.satisfied) {
    pending.push("final_review");
  }

  // 1. Named roles. The DB answer is required; metadata alone never passes.
  let reviewGateReason: ReviewGateReason | undefined;
  if (required.length > 0) {
    const passed = passedRoles(task.metadata);
    if (dbPassed === null) {
      pending.push(...required);
      reviewGateReason = "review_gate_unavailable";
    } else {
      const rolePending = required.filter((r) => !passed.has(r));
      // DB "not passed" with metadata claiming every role passed → trust the
      // DB: every named role stays pending.
      if (dbPassed === false && rolePending.length === 0) pending.push(...required);
      else pending.push(...rolePending);
    }
  }

  // 2/3. PR-check gate — unavailable fails closed.
  let prGateReason: string | undefined;
  if (!prGate) {
    pending.push("pr_check");
    prGateReason = "gate_unavailable";
  } else if (prGate.has_gate && !prGate.ok) {
    pending.push("pr_check");
    prGateReason = prGate.blocked_reason ?? "pr_gate_not_ok";
  } else if (!prGate.has_gate && required.length === 0 && hasUnmergedPr) {
    // 3. No named role and no PR-check gate, and this call would merge a PR:
    // nothing has reviewed what is about to merge. With nothing to merge it
    // is a plain close and is not blocked here.
    pending.push("review_loop");
  }

  if (pending.length === 0) return { blocked: false, required, pr_gate: prGate };
  return {
    blocked: true,
    required,
    pending,
    pr_gate: prGate ?? null,
    ...(prGateReason ? { pr_gate_reason: prGateReason } : {}),
    ...(reviewGateReason ? { review_gate_reason: reviewGateReason } : {}),
  };
}

/** One readable line for a refusal (edge `detail` + Cockpit inline error). */
export function describePending(
  pending: PendingCheck[],
  prGateReason?: string,
  reviewGateReason?: ReviewGateReason,
): string {
  const unavailable = reviewGateReason ? ` (${reviewGateReason})` : "";
  const parts = pending.map((p) => {
    if (p === "qa") return `QA${unavailable}`;
    if (p === "review") return `the reviewer${unavailable}`;
    if (p === "pr_check") return `the PR check gate (Build + Reviewer + Tester${prGateReason ? `: ${prGateReason}` : ""})`;
    if (p === "final_review") return "the final reviewer (independent execution review)";
    return "a named QA runtime/reviewer or a PR check gate (none is set on this gated task, and it has an unmerged PR to merge)";
  });
  return parts.join(" and ");
}
