/**
 * taskCloseOrder — the ordering contract for "close a task, merging its PRs"
 * (T#######). Pure: every side effect is an injected dependency, so the
 * ordering is unit-testable from node without GitHub or a database.
 *
 * Incident (2026-11-10, merge commit aea849fb): the operator pressed Done on the pr-check-gate
 * subtask T####### ("Reviewer tests-and-conflicts check"). Reviewer's own work item had
 * registered PR #2432 in ops.work_item_prs, so public.task_prs_v attributed the
 * PARENT's PR to the subtask. task-close-gate merged #2432 FIRST and only then
 * called task_close_after_merge_gate, which the trg_tasks_00_pr_gate_guard trigger
 * refused (reviewer steps close only via task_pr_check_complete) -> close_flip_failed.
 * The merge had already shipped.
 *
 * The contract this module enforces:
 *   1. PREFLIGHT before anything touches GitHub: the DB dry-runs the exact close
 *      flip (task_close_preflight). A flip that would fail -> nothing is merged.
 *   2. A pr-check-gate step subtask never merges any PR. Its PR bindings are
 *      check references to the parent's PR, not ownership. (It may still close,
 *      if the DB allows it — without merging.)
 *   3. Only after preflight passes are PRs evaluated and merged, then flipped.
 *      A flip that still fails after merging (a race between preflight and flip)
 *      is reported as close_flip_failed_after_merge, never as success.
 *   4. (T#######) The optional review gate runs on the evaluated PRs, after
 *      evaluation and BEFORE any merge. A blocked decision merges nothing and
 *      flips nothing (`review_pending`). An exception from it fails closed.
 *      It never runs for a gate subtask (which never merges anyway).
 *   5. (T#######) A linked PR that was CLOSED WITHOUT MERGING (`skipped`) is
 *      ignored: it is never merged, never blocks, and is not shown to the
 *      review gate. A builder who abandons a PR and opens a new one must not
 *      strand the task behind the abandoned one (T#######: #2496 closed, #2498
 *      merged -> `prs_not_ready` forever). Guard: when EVERY linked PR is
 *      closed-unmerged nothing ever shipped, so the task is not closed as if
 *      code had merged — `no_merged_pr`, nothing merged, nothing flipped. A
 *      task with no linked PR at all is unchanged (plain close).
 */

export type PreflightResult = {
  ok: boolean;
  reason?: string;
  detail?: unknown;
  /** 'build' | 'reviewer' | 'tester' when the task is a pr-check-gate step subtask. */
  gate_role?: string | null;
  already_closed?: boolean;
};

export type PrCandidate = {
  repo: string;
  number: number;
  merged: boolean;
  ready: boolean;
  reason?: string;
  detail?: string;
  /** T#######: closed without merging — ignored for close readiness (see contract 5). */
  skipped?: boolean;
};

/** T#######: a PR that is closed and was never merged. `state` is GitHub's
 * `pr.state` ("open" | "closed"); a merged PR is also "closed" there, so
 * `merged` is checked first. */
export function isClosedUnmerged(pr: { merged?: boolean | null; state?: string | null }): boolean {
  return !pr.merged && String(pr.state ?? "").toLowerCase() === "closed";
}

export type MergeAttempt = { merged: boolean; reason?: string; detail?: string };
export type FlipResult = { ok: boolean; reason?: string; detail?: unknown };

/** T#######: minimal shape of a review-gate decision (task-close-gate's ReviewGateDecision). */
export type ReviewGateLike = { blocked: boolean };

export type CloseOrderDeps<P extends PrCandidate, G extends ReviewGateLike = ReviewGateLike> = {
  preflight: () => Promise<PreflightResult>;
  /** Evaluate the task's linked PRs. Never called when preflight fails or for a gate subtask. */
  evaluate: () => Promise<P[]>;
  /** T#######: review/verify + PR-check gate on the evaluated PRs. Runs before any merge. */
  reviewGate?: (evaluated: P[]) => Promise<G>;
  merge: (pr: P) => Promise<MergeAttempt>;
  flip: () => Promise<FlipResult>;
};

export type CloseOrderOutcome<P extends PrCandidate, G extends ReviewGateLike = ReviewGateLike> =
  | { kind: "already_closed" }
  | { kind: "preflight_failed"; reason: string; detail?: unknown; gate_role?: string | null }
  | { kind: "review_pending"; decision: G | null; error?: string }
  | { kind: "no_merged_pr"; skipped: P[] }
  | { kind: "prs_not_ready"; blocking: P[] }
  | { kind: "merge_failed"; pr: P; reason?: string; detail?: string; merged: P[] }
  | { kind: "flip_failed"; reason: string; detail?: unknown; merged: P[] }
  | { kind: "closed"; merged: P[]; gate_role: string | null; merges_skipped: boolean; skipped?: P[] };

export async function runMergeThenClose<P extends PrCandidate, G extends ReviewGateLike = ReviewGateLike>(
  deps: CloseOrderDeps<P, G>,
): Promise<CloseOrderOutcome<P, G>> {
  // 1. Preflight — proves the flip would commit, BEFORE any merge.
  let pre: PreflightResult;
  try {
    pre = await deps.preflight();
  } catch (e) {
    return { kind: "preflight_failed", reason: "preflight_error", detail: String((e as Error)?.message ?? e) };
  }
  if (pre.already_closed) return { kind: "already_closed" };
  if (!pre.ok) {
    return {
      kind: "preflight_failed",
      reason: pre.reason || "preflight_refused",
      detail: pre.detail,
      gate_role: pre.gate_role ?? null,
    };
  }

  const gateRole = pre.gate_role ?? null;

  // 2. A gate subtask never merges. Close it (the DB already said it may) and stop.
  if (gateRole) {
    const flip = await deps.flip();
    if (!flip.ok) return { kind: "flip_failed", reason: flip.reason || "unknown", detail: flip.detail, merged: [] };
    return { kind: "closed", merged: [], gate_role: gateRole, merges_skipped: true };
  }

  // 3. The PR-owning task: evaluate, merge, flip.
  const linked = await deps.evaluate();

  // T#######: closed-unmerged PRs are ignored from here on. If that leaves
  // nothing, no code ever shipped for this task — refuse, merge and flip nothing.
  const skipped = linked.filter((p) => p.skipped);
  const evaluated = linked.filter((p) => !p.skipped);
  if (linked.length > 0 && evaluated.length === 0) return { kind: "no_merged_pr", skipped };

  // 4. T####### review gate — after evaluation, before any merge. Fails closed.
  if (deps.reviewGate) {
    let decision: G;
    try {
      decision = await deps.reviewGate(evaluated);
    } catch (e) {
      return { kind: "review_pending", decision: null, error: String((e as Error)?.message ?? e) };
    }
    if (decision.blocked) return { kind: "review_pending", decision };
  }

  const blocking = evaluated.filter((p) => !p.merged && !p.ready);
  if (blocking.length > 0) return { kind: "prs_not_ready", blocking };

  const merged: P[] = [];
  for (const p of evaluated) {
    if (p.merged) {
      merged.push(p);
      continue;
    }
    const m = await deps.merge(p);
    if (!m.merged) return { kind: "merge_failed", pr: p, reason: m.reason, detail: m.detail, merged };
    merged.push(p);
  }

  const flip = await deps.flip();
  if (!flip.ok) return { kind: "flip_failed", reason: flip.reason || "unknown", detail: flip.detail, merged };
  return { kind: "closed", merged, gate_role: null, merges_skipped: false, skipped };
}
