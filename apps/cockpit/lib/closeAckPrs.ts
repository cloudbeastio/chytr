/**
 * T####### — what a `task_close_ack` approve click will merge, and which
 * cards may ride a batch approve.
 *
 * Approving a close-ack runs `task-close-gate` `merge_and_close`, which
 * merges every PR bound to the card's task(s). On 2026-11-05 three PRs
 * (#2394, #2395, #2396) merged into qa from close-ack approvals because the
 * card said only "move T… to done" and the cards were approved in a batch.
 * This module is the single place the Cockpit decides (a) which PRs a
 * close-ack card names and (b) which item_types are excluded from batch
 * approve, so `ApprovalsList`, `SwipeCard`, `SwipeDetail` and the bulk route
 * cannot drift.
 *
 * No path-alias imports on purpose — `tests/close-ack-merge-gate.test.mjs`
 * imports this file directly under node's type stripping.
 */

export type CloseAckPr = {
  /** `owner/name` when known. */
  repo: string | null;
  number: number | null;
  /** http(s) only — never a producer-supplied `javascript:` value. */
  url: string | null;
  /** `owner/name#123`, `#123`, or the url. */
  label: string;
  /** T#######: the cached GitHub state, when known. A `merged` PR is already
   * in; an `open` one is what the click merges. Closed-unmerged PRs are never
   * in this list (see `closeAckPrSets`). */
  state?: PrState | null;
};

/** `public.github_pull_requests.state`. */
export type PrState = "open" | "merged" | "closed";

/** `owner/name#123` (repo lower-cased) -> cached state. Built by the caller
 * from `github_pull_requests`; a PR missing from it has unknown state. */
export type PrStateMap = ReadonlyMap<string, PrState>;

export function prStateKey(repo: string, number: number): string {
  return `${repo.toLowerCase()}#${number}`;
}

/** One row of `public.task_prs_list` (the same junction `merge_and_close`
 * merges, via `task_prs_v`). Only the fields this module reads. */
export type TaskPrBinding = {
  task_id: string | null;
  repo_full_name: string | null;
  pr_number: number | null;
  pr_url: string | null;
};

/** item_types a bulk APPROVE must never touch. A close-ack approve merges
 * PRs (T#######); a merge proposal needs a chosen survivor. Bulk REJECT is
 * unaffected. */
export const BATCH_APPROVE_EXCLUDED_ITEM_TYPES: ReadonlySet<string> = new Set([
  "task_close_ack",
  "merge_proposal",
]);

export function isBatchApprovable(itemType: string | null | undefined): boolean {
  return !BATCH_APPROVE_EXCLUDED_ITEM_TYPES.has(String(itemType ?? ""));
}

function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? trimmed : null;
  } catch {
    return null;
  }
}

function parseGithubPrUrl(url: string): { repo: string; number: number } | null {
  const m = url.match(/^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/);
  return m ? { repo: m[1]!, number: Number(m[2]) } : null;
}

function labelFor(repo: string | null, number: number | null, url: string | null): string {
  if (repo && number != null) return `${repo}#${number}`;
  if (number != null) return `#${number}`;
  return url ?? "linked PR";
}

function toPr(repo: unknown, number: unknown, url: unknown): CloseAckPr | null {
  const safe = safeHttpUrl(url);
  const parsed = safe ? parseGithubPrUrl(safe) : null;
  const r = typeof repo === "string" && /^[\w.-]+\/[\w.-]+$/.test(repo.trim()) ? repo.trim() : parsed?.repo ?? null;
  const n = typeof number === "number" && Number.isInteger(number) && number > 0 ? number : parsed?.number ?? null;
  if (!safe && (r == null || n == null)) return null;
  return { repo: r, number: n, url: safe, label: labelFor(r, n, safe) };
}

/**
 * T#######: the card's linked PRs split into the ones the approve click acts
 * on (`prs`: open -> will merge, merged -> already in, unknown state -> may
 * merge) and the ones it ignores (`skipped`: closed without merging — an
 * abandoned attempt; `task-close-gate` skips them too). With no `states` map
 * nothing is skipped (state unknown is never treated as closed).
 */
export function closeAckPrSets(
  taskIds: readonly string[],
  bindings: readonly TaskPrBinding[],
  metadata: Record<string, unknown> | null | undefined,
  states?: PrStateMap,
): { prs: CloseAckPr[]; skipped: CloseAckPr[] } {
  const prs: CloseAckPr[] = [];
  const skipped: CloseAckPr[] = [];
  for (const pr of allCloseAckPrs(taskIds, bindings, metadata)) {
    const state = pr.repo && pr.number != null ? states?.get(prStateKey(pr.repo, pr.number)) ?? null : null;
    if (state === "closed") skipped.push({ ...pr, state });
    else prs.push(state ? { ...pr, state } : pr);
  }
  return { prs, skipped };
}

/**
 * Every PR a close-ack approve would merge (or that already merged): the
 * junction bindings of the card's task(s), plus the `metadata.pr_url` stamped
 * on the card. Deduped by `repo#number` (falling back to the url), junction
 * rows first. With `states`, closed-unmerged PRs are left out (T#######).
 */
export function closeAckPrs(
  taskIds: readonly string[],
  bindings: readonly TaskPrBinding[],
  metadata: Record<string, unknown> | null | undefined,
  states?: PrStateMap,
): CloseAckPr[] {
  return closeAckPrSets(taskIds, bindings, metadata, states).prs;
}

function allCloseAckPrs(
  taskIds: readonly string[],
  bindings: readonly TaskPrBinding[],
  metadata: Record<string, unknown> | null | undefined,
): CloseAckPr[] {
  const want = new Set(taskIds);
  const out: CloseAckPr[] = [];
  const seen = new Set<string>();
  const push = (pr: CloseAckPr | null) => {
    if (!pr) return;
    const key = pr.repo && pr.number != null ? `${pr.repo}#${pr.number}` : pr.url ?? pr.label;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(pr);
  };
  for (const b of bindings) {
    if (!b.task_id || !want.has(b.task_id)) continue;
    push(toPr(b.repo_full_name, b.pr_number, b.pr_url));
  }
  const evidence = metadata?.evidence;
  push(toPr(metadata?.repo, metadata?.pr_number, metadata?.pr_url));
  if (evidence && typeof evidence === "object" && !Array.isArray(evidence)) {
    push(toPr(null, null, (evidence as Record<string, unknown>).pr_url));
  }
  return out;
}

/**
 * The approve consequence line for a close-ack card. `prs === undefined`
 * means the enrichment did not run or failed — never claim "nothing to
 * merge" then; say what the click may do.
 */
export function closeAckApproveText(
  task: string,
  prs: readonly CloseAckPr[] | undefined,
  skipped: readonly CloseAckPr[] = [],
): string {
  if (prs === undefined) {
    return `merge any PR linked to ${task}, then move it to done`;
  }
  // T#######: closed-unmerged PRs are ignored by the gate — say so, never list them as merges.
  const skippedNote = skipped.length
    ? `; skipped, closed without merging: ${skipped.map((p) => p.label).join(", ")}`
    : "";
  if (!prs.length) {
    if (skipped.length) {
      // Every linked PR was abandoned: the gate refuses (no_merged_pr) — nothing shipped.
      return `blocked — every PR linked to ${task} was closed without merging (${skipped.map((p) => p.label).join(", ")}), so nothing shipped; approving will not close it`;
    }
    return `move ${task} to done (no linked PR to merge)`;
  }
  const toMerge = prs.filter((p) => p.state !== "merged");
  const merged = prs.filter((p) => p.state === "merged");
  const mergedNote = merged.length ? `${merged.map((p) => p.label).join(", ")} already merged` : "";
  if (!toMerge.length) {
    return `move ${task} to done (${mergedNote}; nothing left to merge${skippedNote})`;
  }
  const names = toMerge.map((p) => p.label).join(", ");
  const tail = [mergedNote, skippedNote.replace(/^; /, "")].filter(Boolean).join("; ");
  return `merge ${toMerge.length === 1 ? "PR" : "PRs"} ${names}, then move ${task} to done${tail ? ` (${tail})` : ""}`;
}
