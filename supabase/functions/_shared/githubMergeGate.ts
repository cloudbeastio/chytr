/**
 * Shared "is this PR safe to auto-merge, and merge it" gate.
 *
 * T####### (the operator, 2026-09-11): `task_request_close` reads a task's
 * `human_approval_to_close` flag — when false and a PR is linked, the task
 * shouldn't wait for the next 15-min `auto-merge-routine.yml` tick; the MCP
 * close call merges it synchronously, right now, using the SAME rule that
 * workflow applies to `routine`-labeled PRs: open + mergeable (no conflicts)
 * + every check-run on the head SHA completed and success|neutral|skipped
 * (latest run per name — a superseded `cancelled` run next to a later
 * success must not block, same fix as T#######/2026-09-07) + a MERGE COMMIT,
 * never a squash (squashing collapses the per-entity structured commit
 * payloads this repo indexes on — (internal spec) "Routine PR merge policy").
 *
 * Never raises. Every branch returns a result the caller reports as a
 * blocker on the task rather than failing the whole close call — a task
 * whose PR isn't ready yet just stays open, exactly as if no close had been
 * requested.
 *
 * T#######: `evaluateReadiness` below is the same GET+evaluate half of
 * `mergeIfReady`, pulled out so a caller can ask "is this PR safe to merge?"
 * WITHOUT merging it — the read-only "context" pass the `task-close-gate`
 * edge function (Cockpit's single done-gate chokepoint) needs to preview
 * every PR linked to a task before deciding whether to merge any of them.
 * `mergeIfReady`'s exported signature and every external behavior are
 * UNCHANGED — it now calls `evaluateReadiness` internally instead of
 * duplicating the GET+evaluate logic, but still returns the same
 * `MergeOutcome` shape the MCP `task_request_close` tool
 * (`supabase/functions/mcp/taskCommentTools.ts`) depends on.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { getInstallationToken, githubApiGet, githubApiPut } from "./githubAppInstallation.ts";
// T#######: the SAME verdict auto-merge-routine.yml uses (PR-event preference
// + latest-per-name). One implementation, two callers — no drift.
import { verdictFromPayload } from "./checkRunVerdict.mjs";

export type PrRef = { repo: string; number: number };

const PR_URL_RE = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/i;

/** Parse `https://github.com/<owner>/<repo>/pull/<n>` (trailing slash/query ok). */
export function parsePrUrl(url: string): PrRef | null {
  const m = PR_URL_RE.exec(String(url ?? "").trim());
  if (!m) return null;
  const number = Number(m[2]);
  if (!Number.isFinite(number) || number <= 0) return null;
  return { repo: m[1]!.toLowerCase(), number };
}

type CheckRun = {
  name: string;
  id: number;
  status: string;
  conclusion: string | null;
  check_suite?: { id?: number | null } | null;
};
type WorkflowRun = {
  id: number;
  event: string;
  check_suite_id?: number | null;
  conclusion?: string | null;
  status?: string | null;
  workflow_id?: number | null;
  name?: string | null;
};

export type CheckRunSummary = { name: string; status: string; conclusion: string | null };

/** Max pages of 100 to read — a head SHA with >1000 check runs is not a real PR. */
const MAX_PAGES = 10;

/**
 * Same evaluation as auto-merge-routine.yml (shared `checkRunVerdict.mjs`):
 * group check-runs by name; when a name has BOTH pull_request-event and
 * push-event runs, only the pull_request runs count (T####### — a push run
 * can green-wash a PR-scoped hard-gate FAILURE); within that pool keep the
 * highest-id (latest) run (T#######); require every selected run to be
 * `completed` with conclusion in {success, neutral, skipped}. Zero checks
 * reported at all means CI hasn't started yet — not ready, not an error.
 *
 * T#######: before this, the edge gate used latest-per-name only and read a
 * single page of 100 check-runs. Both gaps are closed here: event preference
 * via the head SHA's workflow runs, and check-runs are paginated.
 */
async function evaluateChecks(
  repo: string,
  sha: string,
  token: string,
): Promise<{ ok: boolean; reason?: string; runs: CheckRunSummary[] }> {
  const runs: CheckRun[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await githubApiGet(`/repos/${repo}/commits/${sha}/check-runs?per_page=100&page=${page}`, token);
    if (!res.ok) {
      return { ok: false, reason: `check_runs_fetch_failed_${res.status}`, runs: [] };
    }
    const body = res.json as { check_runs?: CheckRun[] } | null;
    const batch = body?.check_runs ?? [];
    runs.push(...batch);
    if (batch.length < 100) break;
  }
  if (runs.length === 0) return { ok: false, reason: "no_checks", runs: [] };

  // Event map for the PR-event preference. A failed fetch must NOT silently
  // degrade to latest-per-name (that is the green-wash this guards against):
  // treat it as not-ready and let the caller retry.
  const wfRes = await githubApiGet(`/repos/${repo}/actions/runs?head_sha=${sha}&per_page=100`, token);
  if (!wfRes.ok) {
    return { ok: false, reason: `workflow_runs_fetch_failed_${wfRes.status}`, runs: [] };
  }
  const workflowRuns = ((wfRes.json as { workflow_runs?: WorkflowRun[] } | null)?.workflow_runs ?? []).map(
    (w) => ({
      id: w.id,
      event: w.event,
      check_suite_id: w.check_suite_id ?? null,
      conclusion: w.conclusion ?? null,
      // T#######: status/workflow_id/name let the verdict see a newer run
      // still in flight behind a concurrency-cancelled one.
      status: w.status ?? null,
      workflow_id: w.workflow_id ?? null,
      name: w.name ?? null,
    }),
  );

  const verdict = verdictFromPayload({
    check_runs: runs.map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      conclusion: r.conclusion,
      check_suite_id: r.check_suite?.id ?? null,
    })),
    workflow_runs: workflowRuns,
  }) as {
    ok: boolean;
    state: "green" | "pending" | "red" | "none";
    selected: Array<{ name: string; status: string; conclusion: string | null }>;
  };
  const summaries: CheckRunSummary[] = verdict.selected.map((c) => ({
    name: c.name,
    status: c.status,
    conclusion: c.conclusion,
  }));
  // T#######: checks still running (or a cancelled run superseded by a newer
  // in-flight one) is transient — `checks_pending`, never `checks_red`.
  if (!verdict.ok) {
    return { ok: false, reason: checksReasonForState(verdict.state), runs: summaries };
  }
  return { ok: true, runs: summaries };
}

/**
 * T#######: map the shared verdict's state to the gate's reason vocabulary.
 * Only a completed non-green check with nothing newer in flight is red.
 */
export function checksReasonForState(state: string): string {
  if (state === "pending") return "checks_pending";
  if (state === "none") return "no_checks";
  return "checks_red";
}

/**
 * T#######: blocked reasons that self-resolve without a human — no
 * close-blocked callout. Mirrors `c_transient` in public.task_pr_close_blocked_notify
 * (migration *_task_pr_close_blocked_checks_pending.sql); the DB stays the
 * authority, this short-circuit just saves the round trip.
 */
export const TRANSIENT_BLOCK_REASONS: ReadonlySet<string> = new Set([
  "mergeability_pending",
  "no_head_sha",
  "checks_pending",
]);

export type ReadinessResult = {
  merged: boolean;
  ready: boolean; // true only when NOT merged AND open+non-draft+mergeable+every check green
  reason?: string; // set when ready=false && merged=false (mergeIfReady's reason vocabulary)
  detail?: string;
  state?: string; // pr.state, when fetched
  draft?: boolean;
  headSha?: string | null;
  mergeSha?: string; // when merged=true, the merge commit sha if known (else headSha)
  checks: CheckRunSummary[]; // every latest-per-name check run evaluated (empty if not reached / no_checks)
};

/**
 * GET the PR + its check-runs and report readiness WITHOUT merging. Never
 * throws — every branch (token mint failure, PR fetch failure, not open,
 * draft, conflicting, pending mergeability, no head sha, checks red) is
 * folded into the returned `reason`. This is the GET+evaluate half of
 * `mergeIfReady`, pulled out so a caller can preview readiness across many
 * PRs before deciding whether to merge any of them (see file header).
 */
export async function evaluateReadiness(repo: string, number: number): Promise<ReadinessResult> {
  let token: string;
  try {
    token = (await getInstallationToken()).token;
  } catch (e) {
    return {
      merged: false,
      ready: false,
      reason: "github_app_unavailable",
      detail: String(e instanceof Error ? e.message : e),
      checks: [],
    };
  }

  const prRes = await githubApiGet(`/repos/${repo}/pulls/${number}`, token);
  if (!prRes.ok) {
    return {
      merged: false,
      ready: false,
      reason: `pr_fetch_failed_${prRes.status}`,
      detail: prRes.text?.slice(0, 300),
      checks: [],
    };
  }
  const pr = prRes.json as {
    state?: string;
    draft?: boolean;
    merged?: boolean;
    mergeable?: boolean | null;
    mergeable_state?: string;
    head?: { sha?: string };
  } | null;

  if (pr?.merged) {
    const headSha = pr.head?.sha ?? "";
    return { merged: true, ready: false, state: pr.state, draft: pr.draft, headSha, mergeSha: headSha, checks: [] };
  }
  if (!pr || pr.state !== "open") {
    return { merged: false, ready: false, reason: "not_open", state: pr?.state, checks: [] };
  }
  if (pr.draft) {
    return { merged: false, ready: false, reason: "draft", state: pr.state, draft: true, checks: [] };
  }
  if (pr.mergeable === false || pr.mergeable_state === "dirty" || pr.mergeable_state === "blocked") {
    return {
      merged: false,
      ready: false,
      reason: "conflicting",
      detail: pr.mergeable_state,
      state: pr.state,
      draft: pr.draft,
      checks: [],
    };
  }
  if (pr.mergeable == null) {
    // GitHub hasn't finished computing mergeability yet — try again shortly.
    return { merged: false, ready: false, reason: "mergeability_pending", state: pr.state, draft: pr.draft, checks: [] };
  }
  const headSha = pr.head?.sha;
  if (!headSha) {
    return { merged: false, ready: false, reason: "no_head_sha", state: pr.state, draft: pr.draft, checks: [] };
  }

  const checks = await evaluateChecks(repo, headSha, token);
  if (!checks.ok) {
    return {
      merged: false,
      ready: false,
      reason: checks.reason ?? "checks_not_green",
      state: pr.state,
      draft: pr.draft,
      headSha,
      checks: checks.runs,
    };
  }

  return { merged: false, ready: true, state: pr.state, draft: pr.draft, headSha, checks: checks.runs };
}

/**
 * T####### — the GitHub facts the PR check gate needs to stop sprawling: head SHA, merged +
 * merge SHA, and the FULL changed-file list (paginated; GitHub serves at most 3000 files). The
 * DB (`task_pr_gate_record_pr`) decides docs-only from `files` with its path allowlist;
 * `files_complete=false` (truncated / failed page) is never docs-only there. Never throws.
 */
export type PrGateFacts = {
  ok: boolean;
  error?: string;
  pr_url: string;
  head_sha: string | null;
  merged: boolean;
  merge_sha: string | null;
  base_ref: string | null;
  files: string[];
  files_complete: boolean;
};

export async function fetchPrGateFacts(repo: string, number: number): Promise<PrGateFacts> {
  const pr_url = `https://github.com/${repo}/pull/${number}`;
  const empty: PrGateFacts = {
    ok: false, pr_url, head_sha: null, merged: false, merge_sha: null, base_ref: null, files: [], files_complete: false,
  };
  let token: string;
  try {
    token = (await getInstallationToken()).token;
  } catch (e) {
    return { ...empty, error: `github_app_unavailable: ${String(e instanceof Error ? e.message : e)}` };
  }
  const prRes = await githubApiGet(`/repos/${repo}/pulls/${number}`, token);
  if (!prRes.ok) return { ...empty, error: `pr_fetch_failed_${prRes.status}` };
  const pr = prRes.json as {
    merged?: boolean;
    merge_commit_sha?: string | null;
    changed_files?: number;
    head?: { sha?: string };
    base?: { ref?: string };
  } | null;
  const files: string[] = [];
  let complete = true;
  for (let page = 1; page <= 30; page++) {
    const res = await githubApiGet(`/repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`, token);
    if (!res.ok) {
      complete = false;
      break;
    }
    const batch = (res.json as Array<{ filename?: string; previous_filename?: string }> | null) ?? [];
    for (const f of batch) {
      if (f.filename) files.push(f.filename);
      // a rename moves a file OUT of its old path too — both paths must be docs
      if (f.previous_filename) files.push(f.previous_filename);
    }
    if (batch.length < 100) break;
    if (page === 30) complete = false;
  }
  const expected = typeof pr?.changed_files === "number" ? pr.changed_files : null;
  const distinctNew = new Set(files).size;
  if (expected == null || distinctNew < expected) complete = false;
  return {
    ok: true,
    pr_url,
    head_sha: pr?.head?.sha ?? null,
    merged: Boolean(pr?.merged),
    merge_sha: pr?.merged ? (pr?.merge_commit_sha ?? null) : null,
    base_ref: pr?.base?.ref ?? null,
    files,
    files_complete: complete,
  };
}

export type MergeOutcome =
  | { merged: true; sha: string; headSha: string }
  | { merged: false; reason: string; detail?: string };

/**
 * GET the PR, confirm open + mergeable + every check green, then PUT-merge
 * with `merge_method: "merge"` (never squash). If the PR is already merged
 * (a race with the cron tick, or a duplicate close call) this reports
 * `merged: true` too — the caller should still proceed to flip the task.
 */
export async function mergeIfReady(repo: string, number: number): Promise<MergeOutcome> {
  const readiness = await evaluateReadiness(repo, number);

  if (readiness.merged) {
    const headSha = readiness.headSha ?? "";
    return { merged: true, sha: readiness.mergeSha ?? headSha, headSha };
  }
  if (!readiness.ready) {
    return { merged: false, reason: readiness.reason ?? "not_ready", detail: readiness.detail };
  }

  const headSha = readiness.headSha!;
  let token: string;
  try {
    token = (await getInstallationToken()).token;
  } catch (e) {
    return {
      merged: false,
      reason: "github_app_unavailable",
      detail: String(e instanceof Error ? e.message : e),
    };
  }

  const mergeRes = await githubApiPut(`/repos/${repo}/pulls/${number}/merge`, token, {
    merge_method: "merge", // NEVER squash — see file header.
    sha: headSha,
  });
  if (!mergeRes.ok) {
    return { merged: false, reason: "merge_rejected", detail: mergeRes.text?.slice(0, 300) };
  }
  const mergeBody = mergeRes.json as { sha?: string; merged?: boolean } | null;
  if (!mergeBody?.merged) {
    return { merged: false, reason: "merge_response_not_merged", detail: mergeRes.text?.slice(0, 300) };
  }
  return { merged: true, sha: mergeBody.sha ?? headSha, headSha };
}

/**
 * T#######: report a non-transient close-gate block as a Cockpit callout via
 * `public.task_pr_close_blocked_notify` (20260928155000_task_pr_close_blocked_
 * callout.sql) — the DB function owns the actual skip/dedup rules (transient
 * reasons, gated tasks, already-closed tasks, a 6h dedup window); this helper
 * only shapes the call so both callers (task-close-gate/index.ts,
 * taskCommentTools.ts's closeUngatedTask) don't duplicate the RPC shape.
 * Best-effort — swallows any error so a notification failure never blocks or
 * fails the close attempt itself; the DB function already never raises, so
 * this only guards against a transport-level failure (network, auth).
 */
export async function notifyTaskPrBlocked(
  sb: SupabaseClient,
  params: {
    taskId: string;
    reason: string;
    repo?: string;
    prNumber?: number;
    prUrl?: string;
    detail?: string;
    actor?: string;
  },
): Promise<void> {
  if (TRANSIENT_BLOCK_REASONS.has(params.reason)) return; // T####### — transient, no callout
  try {
    await sb.rpc("task_pr_close_blocked_notify", {
      p_task_id: params.taskId,
      p_reason: params.reason,
      p_repo: params.repo ?? null,
      p_pr_number: params.prNumber ?? null,
      p_pr_url: params.prUrl ?? null,
      p_detail: params.detail ?? null,
      p_actor: params.actor ?? null,
    });
  } catch {
    // Best-effort — see doc comment above.
  }
}
