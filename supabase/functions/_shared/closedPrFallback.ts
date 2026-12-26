/**
 * closedPrFallback — T#######: what an UNGATED close does when the PR it was
 * pointed at turns out to be closed without merging (an abandoned attempt).
 *
 * `closeUngatedTask` (MCP `task_request_close` / `work_item_checkin`) works on
 * ONE PR url (the call's arg, the evidence, or the newest task link). Before
 * this, a closed-unmerged PR there came back as `not_open` and blocked the
 * close forever, even when the task's real PR had merged long ago. Now that PR
 * is skipped and the task's OTHER linked PRs (`public.task_prs_v`) are tried:
 *   - a merged one  -> the task closes on it;
 *   - an open one   -> it must be ready (unchanged rule) and is merged;
 *   - none left     -> `no_merged_pr`: nothing shipped, the task is NOT closed.
 *
 * Pure: the merge call is injected, so the choice is unit-testable from node
 * without GitHub. Same rule as `taskCloseOrder.ts` contract 5 (Cockpit path).
 */

export type LinkedPr = { repo: string; number: number; pr_state?: string | null };

export type MergeResult =
  | { merged: true; sha: string; headSha: string }
  | { merged: false; reason: string; detail?: string };

export type FallbackOutcome =
  | { kind: "merged"; pr: LinkedPr; sha: string; headSha: string; skipped: LinkedPr[] }
  | { kind: "blocked"; pr: LinkedPr; reason: string; detail?: string; skipped: LinkedPr[] }
  | { kind: "no_merged_pr"; skipped: LinkedPr[] };

/** `mergeIfReady`/`evaluateReadiness` report a PR that is neither merged nor
 * open as `not_open` — i.e. closed without merging. */
export const CLOSED_UNMERGED_REASON = "not_open";

const key = (p: LinkedPr) => `${p.repo.toLowerCase()}#${p.number}`;

/**
 * Try the task's other linked PRs after `closed` (already known closed-unmerged)
 * was skipped. Cached-merged PRs go first so a shipped PR wins over an open one.
 * The live GitHub answer decides — the cache only orders the attempts.
 */
export async function mergeFirstLivePr(
  closed: LinkedPr,
  linked: LinkedPr[],
  merge: (repo: string, number: number) => Promise<MergeResult>,
): Promise<FallbackOutcome> {
  const skipped: LinkedPr[] = [closed];
  const seen = new Set<string>([key(closed)]);
  const candidates: LinkedPr[] = [];
  for (const p of linked) {
    if (!p.repo || !Number.isFinite(p.number) || seen.has(key(p))) continue;
    seen.add(key(p));
    candidates.push(p);
  }
  candidates.sort((a, b) => Number(b.pr_state === "merged") - Number(a.pr_state === "merged"));

  for (const pr of candidates) {
    const m = await merge(pr.repo, pr.number);
    if (m.merged) return { kind: "merged", pr, sha: m.sha, headSha: m.headSha, skipped };
    if (m.reason === CLOSED_UNMERGED_REASON) {
      skipped.push(pr);
      continue;
    }
    return { kind: "blocked", pr, reason: m.reason, detail: m.detail, skipped };
  }
  return { kind: "no_merged_pr", skipped };
}
