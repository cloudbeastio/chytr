/**
 * reviewLoopSubmit — T####### (W#######). Pure decision for the MCP
 * `task_request_close` tool on a GATED task that is in the review loop
 * (reviewer_id and/or verifier_id set) but was called WITHOUT a pr_url.
 *
 * Incident (T#######, 2026-11-18): the task was reassigned review -> todo -> doing.
 * The reviewer's task_review_verdict(pass) was refused (task in `doing`), and the
 * assignee's task_request_close with no pr_url raised `review_pending` ("close-ack
 * only after both have passed"). Each side waited on the other.
 *
 * The DB already has the right transition: task_request_close WITH p_pr_url moves a
 * loop task doing|stuck -> qa (QA runtime set) or review (reviewer only), clears stale
 * passes, and mints no card; the reviewer then passes it there and the card is minted.
 * The agent just never passed the PR. This planner fills it in from the task's own
 * linked PR (the same lookup closeUngatedTask uses), and when there is none it returns
 * a blocked outcome that names the exact next step instead of raising.
 *
 * No side effects: the caller does the task_links lookup and the RPC.
 */

export type ReviewLoopTask = {
  status: string;
  reviewer_id: string | null;
  verifier_id: string | null;
};

export type ReviewLoopPlan =
  /** Not a loop task in doing/stuck, or a PR was supplied: call the RPC exactly as before. */
  | { action: "passthrough" }
  /** Re-submit into the loop with this PR url (doing|stuck -> qa|review). */
  | { action: "submit"; pr_url: string; source: "task_links"; submit_to: "qa" | "review" }
  /** Loop task in doing/stuck with no PR anywhere: blocked with the exact next step. */
  | { action: "blocked"; reason: "review_submit_needs_pr"; submit_to: "qa" | "review"; detail: string };

export function isReviewLoopTask(t: Pick<ReviewLoopTask, "reviewer_id" | "verifier_id">): boolean {
  return Boolean(t.reviewer_id) || Boolean(t.verifier_id);
}

export function submitTarget(t: Pick<ReviewLoopTask, "verifier_id">): "qa" | "review" {
  return t.verifier_id ? "qa" : "review";
}

export function planReviewLoopSubmit(input: {
  task: ReviewLoopTask;
  shortId?: string | null;
  prUrlArg?: string;
  evidenceUrl?: string;
  linkedPrUrl?: string | null;
}): ReviewLoopPlan {
  const { task } = input;
  if (!isReviewLoopTask(task)) return { action: "passthrough" };
  if (task.status !== "doing" && task.status !== "stuck") return { action: "passthrough" };
  if ((input.prUrlArg ?? "").trim() || (input.evidenceUrl ?? "").trim()) return { action: "passthrough" };

  const to = submitTarget(task);
  const linked = (input.linkedPrUrl ?? "").trim();
  if (linked) return { action: "submit", pr_url: linked, source: "task_links", submit_to: to };

  const who = input.shortId || "this task";
  return {
    action: "blocked",
    reason: "review_submit_needs_pr",
    submit_to: to,
    detail:
      `${who} has a ${task.verifier_id ? "QA runtime" : "reviewer"} and is in ${task.status}, so it must be ` +
      `submitted to the review loop before any verdict can be recorded, and it has no linked PR. ` +
      `Next step (assignee): call task_request_close again with pr_url=<your PR url> — that moves it to ${to}; ` +
      `the ${task.verifier_id ? "QA runtime" : "reviewer"} then gives task_review_verdict there and the close card ` +
      `is minted after every set role passes.`,
  };
}
