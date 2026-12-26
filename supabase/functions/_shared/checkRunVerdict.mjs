/**
 * checkRunVerdict.mjs — the ONE check-run verdict both auto-merge paths use.
 *
 * Pure ESM, no I/O, importable from Deno edge functions (githubMergeGate.ts)
 * and from Node (scripts/lib/auto-merge-check-verdict.mjs → the
 * auto-merge-routine.yml workflow, and tests/). Same pattern as
 * sdrMemberBookingSignals.mjs.
 *
 * T####### (2026-11-12): moved here from scripts/lib so the edge merge gate
 * (task_request_close / task-close-gate → mergeIfReady) and the cron workflow
 * cannot drift. Before this, githubMergeGate.ts used latest-per-name ONLY and
 * lacked the T####### pull_request-event preference — a newer push-event
 * SUCCESS could green-wash an older pull_request-event FAILURE on the edge
 * path even though the workflow path refused it.
 *
 * T####### (2026-09-07): evaluate latest check-run per name (max id), so a
 * superseded `cancelled` QA-gate run does not wedge green routine PRs.
 *
 * T####### (2026-09-09): when the same check name has BOTH a pull_request-event
 * run and a push-event run on the same head SHA, prefer the pull_request run.
 *
 * T####### (2026-12-02): split "not green" into PENDING vs RED. qa-gate.yml
 * used to cancel its first run when the `routine` label landed seconds after
 * `opened`; a check-in in that window saw the `cancelled` run (replacement
 * still queued) and the close-blocked notify path raised a false
 * "can't auto-close (checks_red)". `state` is now:
 *   - "pending" — every non-green selected check is still queued/in_progress,
 *     OR is a `cancelled` run superseded by a newer, not-yet-completed
 *     workflow run of the same workflow (+ event) on the same head SHA;
 *   - "red"     — at least one selected check completed non-green with
 *     nothing newer in flight (failure / timed_out / cancelled / …);
 *   - "green" / "none" (no checks at all).
 * `ok` is unchanged (green only), so auto-merge-routine.yml behaves the same.
 */

export const GREEN = new Set(["success", "neutral", "skipped"]);

/** Events that represent the PR-scoped verdict (authoritative for merge). */
export const PR_EVENTS = new Set(["pull_request", "pull_request_target"]);

/**
 * @typedef {{ id: number, name: string, status: string, conclusion: string|null, check_suite_id?: number|null }} CheckRun
 * @typedef {{ id: number, event: string, check_suite_id?: number|null, conclusion?: string|null, status?: string|null, workflow_id?: number|null, name?: string|null }} WorkflowRun
 * @typedef {{ name: string, id: number, status: string, conclusion: string|null, event: string|null, preferred: boolean, check_suite_id?: number|null, superseded_in_flight?: boolean }} SelectedCheck
 */

/**
 * Build check_suite_id → event map from workflow runs.
 * @param {WorkflowRun[]} workflowRuns
 * @returns {Map<number, string>}
 */
export function suiteEventMap(workflowRuns) {
  const map = new Map();
  for (const run of workflowRuns ?? []) {
    const suiteId = run.check_suite_id;
    if (suiteId == null) continue;
    // First write wins; suites are 1:1 with a workflow run.
    if (!map.has(suiteId)) map.set(suiteId, run.event ?? null);
  }
  return map;
}

/**
 * Pick the governing check-run per name.
 * Prefer PR-event runs when any exist for that name; within the chosen pool,
 * take max id (T####### cancelled-run resilience).
 *
 * @param {CheckRun[]} checkRuns
 * @param {WorkflowRun[]} workflowRuns
 * @returns {SelectedCheck[]}
 */
export function selectLatestChecks(checkRuns, workflowRuns = []) {
  const events = suiteEventMap(workflowRuns);
  /** @type {Map<string, Array<CheckRun & { event: string|null }>>} */
  const byName = new Map();

  for (const raw of checkRuns ?? []) {
    if (!raw || !raw.name) continue;
    const suiteId = raw.check_suite_id ?? raw.check_suite?.id ?? null;
    const event = suiteId != null ? (events.get(suiteId) ?? null) : null;
    const row = {
      id: Number(raw.id),
      name: raw.name,
      status: raw.status,
      conclusion: raw.conclusion,
      check_suite_id: suiteId,
      event,
    };
    if (!byName.has(row.name)) byName.set(row.name, []);
    byName.get(row.name).push(row);
  }

  const selected = [];
  for (const [name, rows] of byName) {
    const prRows = rows.filter((r) => r.event && PR_EVENTS.has(r.event));
    const pool = prRows.length > 0 ? prRows : rows;
    const preferred = prRows.length > 0 && prRows.length < rows.length;
    let best = pool[0];
    for (const r of pool) {
      if (r.id > best.id) best = r;
    }
    selected.push({
      name,
      id: best.id,
      status: best.status,
      conclusion: best.conclusion,
      event: best.event,
      preferred,
      check_suite_id: best.check_suite_id ?? null,
    });
  }

  // Stable order for diffs / logs.
  selected.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);

  // T#######: a selected `cancelled` check whose workflow run has a NEWER run
  // of the same workflow (+ same event) still in flight was superseded by a
  // concurrency cancel — the replacement's check-run may not exist yet.
  for (const c of selected) {
    if (c.status === "completed" && c.conclusion === "cancelled") {
      c.superseded_in_flight = hasNewerRunInFlight(c.check_suite_id, workflowRuns);
    }
  }
  return selected;
}

/**
 * True when the workflow run that owns `suiteId` has a newer (higher id) run
 * of the same workflow and event on the same head SHA that is not completed.
 * Matches on workflow_id when present, else on workflow name.
 * @param {number|null|undefined} suiteId
 * @param {WorkflowRun[]} workflowRuns
 */
export function hasNewerRunInFlight(suiteId, workflowRuns = []) {
  if (suiteId == null) return false;
  const own = (workflowRuns ?? []).find((w) => w && w.check_suite_id === suiteId);
  if (!own) return false;
  const sameWorkflow = (w) =>
    own.workflow_id != null && w.workflow_id != null
      ? w.workflow_id === own.workflow_id
      : own.name != null && w.name === own.name;
  return (workflowRuns ?? []).some(
    (w) =>
      w &&
      Number(w.id) > Number(own.id) &&
      sameWorkflow(w) &&
      (w.event ?? null) === (own.event ?? null) &&
      w.status != null &&
      w.status !== "completed",
  );
}

/**
 * @param {SelectedCheck[]} selected
 * @returns {{ ok: boolean, state: "green"|"pending"|"red"|"none", total: number, bad: number, bad_names: string[], pending_names: string[], red_names: string[] }}
 */
export function evaluateSelected(selected) {
  const bad = [];
  const pending = [];
  const red = [];
  for (const c of selected) {
    const green =
      c.status === "completed" && c.conclusion != null && GREEN.has(c.conclusion);
    if (green) continue;
    bad.push(c.name);
    if (c.status !== "completed" || c.superseded_in_flight === true) pending.push(c.name);
    else red.push(c.name);
  }
  const state =
    selected.length === 0 ? "none" : red.length > 0 ? "red" : pending.length > 0 ? "pending" : "green";
  return {
    ok: bad.length === 0 && selected.length > 0,
    state,
    total: selected.length,
    bad: bad.length,
    bad_names: bad,
    pending_names: pending,
    red_names: red,
  };
}

/**
 * Full verdict from API-shaped inputs.
 * @param {{ check_runs?: CheckRun[], workflow_runs?: WorkflowRun[] }} payload
 */
export function verdictFromPayload(payload = {}) {
  const checkRuns = payload.check_runs ?? [];
  const workflowRuns = payload.workflow_runs ?? [];
  const selected = selectLatestChecks(checkRuns, workflowRuns);
  const summary = evaluateSelected(selected);
  return { selected, ...summary };
}
