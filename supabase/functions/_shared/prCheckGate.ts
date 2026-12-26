/**
 * T####### — PR check gate (Reviewer tests-and-conflicts + Tester qa-testing).
 *
 * Pure helpers shared by the MCP `task_request_close` / `task_pr_check_complete`
 * tools. The DB (`task_pr_gate_evaluate`, migration 20261106170000) is the
 * authority on subtask state; this module only mirrors the SHA-match rule so the
 * tool can decide when to reopen, and renders the subtask results the operator sees on the
 * parent `task_close_ack` card. No imports — loadable from node tests.
 */

export type GateSubtask = {
  role: "build" | "reviewer" | "tester" | string;
  short_id?: string | null;
  status: string;
  head_sha?: string | null;
  verdict?: string | null;
  evidence?: unknown;
  pr_url?: string | null;
  auto_pass?: string | null;
  cancel_actor_kind?: string | null;
  waived_by?: string | null;
  waived_at?: string | null;
};

/** T####### — a human (Cockpit session) cancel that waived the gate. */
export type GateWaiver = {
  role: string;
  short_id?: string | null;
  actor_user_id?: string | null;
  actor?: string | null;
  at?: string | null;
  /** The PR head the waiver was given at (bound: a new push invalidates it — Reviewer T####### r2). */
  head_sha?: string | null;
  reason?: string | null;
};

/** T####### — a docs-only PR auto-pass (path allowlist over the PR's GitHub file list). */
export type GateAutoPass = {
  kind: "docs_only" | "docs_only_merged" | string;
  head_sha?: string | null;
  merge_sha?: string | null;
  files_count?: number | null;
};

export type GateEvaluation = {
  has_gate: boolean;
  ok: boolean;
  blocked_reason?:
    | "subtasks_open" | "subtasks_cancelled" | "head_sha_mismatch" | "gate_not_applied" | "gate_runtime_unresolved" | "gate_unavailable"
    | "non_code_task_code_pr";
  /** ok-path reason: waived_by_human | auto_pass_docs_only | non_code | non_code_docs_only | no_repo_work | ... */
  reason?: string;
  detail?: string;
  waiver?: GateWaiver[] | null;
  /** head_sha_mismatch from a human waiver given at another head (or before the head was recorded). */
  waiver_stale?: GateWaiver[] | null;
  auto_pass?: GateAutoPass | null;
  subtasks: GateSubtask[];
};

/** A recorded SHA matches the PR head when one is a prefix of the other (7+ chars). */
export function shaMatches(recorded: string | null | undefined, current: string | null | undefined): boolean {
  const a = String(recorded ?? "").trim().toLowerCase();
  const b = String(current ?? "").trim().toLowerCase();
  if (a.length < 7 || b.length < 7) return false;
  return a.startsWith(b) || b.startsWith(a);
}

const short = (sha?: string | null) => (sha ? String(sha).slice(0, 7) : "?");

function prNumber(url?: string | null): string {
  const m = /\/pull\/(\d+)/.exec(String(url ?? ""));
  return m ? `PR#${m[1]}` : "PR";
}

/** One line per subtask: "Build PR#12 · Reviewer PASS abc1234 · Tester PASS abc1234 (evidence: <links>)". */
export function summarizeGate(subtasks: GateSubtask[]): string {
  const parts: string[] = [];
  for (const s of subtasks) {
    if (s.role === "build") {
      parts.push(`Build ${prNumber(s.pr_url)}`);
      continue;
    }
    const label = s.role === "reviewer" ? "Reviewer" : s.role === "tester" ? "Tester" : s.role;
    const verdict = s.status === "done"
      ? String(s.verdict ?? "pass").toUpperCase() + (s.auto_pass ? ` (auto: ${s.auto_pass})` : "")
      : s.status === "cancelled" && s.waived_by
        ? `WAIVED by human ${s.waived_at ?? ""}`.trim()
        : `OPEN(${s.status})`;
    let ev = "";
    const links = (s.evidence as { links?: unknown } | null | undefined)?.links;
    if (Array.isArray(links) && links.length) ev = ` [${links.map(String).join(", ")}]`;
    parts.push(`${label} ${verdict}${s.head_sha ? " " + short(s.head_sha) : ""}${ev}`);
  }
  return parts.join(" · ");
}

/**
 * T####### — the line printed on the parent task_close_ack card: a human waiver (who + when) or a
 * docs-only auto-pass (head / merge SHA) when the gate cleared that way, else the per-subtask line.
 */
export function summarizeEvaluation(ev: GateEvaluation): string {
  if (ev.reason === "waived_by_human" && Array.isArray(ev.waiver) && ev.waiver.length) {
    const who = ev.waiver
      .map((w) => `${w.role === "gate" ? "gate" : w.role === "reviewer" ? "Reviewer" : w.role === "tester" ? "Tester" : w.role}` +
        ` cancelled by ${w.actor_user_id ? `user ${w.actor_user_id}` : (w.actor ?? "human")}${w.at ? ` at ${w.at}` : ""}` +
        `${w.head_sha ? ` @${short(w.head_sha)}` : ""}` +
        `${w.reason ? ` (${w.reason})` : ""}`)
      .join("; ");
    return `WAIVED by human — ${who}`;
  }
  if ((ev.reason === "auto_pass_docs_only" || ev.reason === "non_code_docs_only") && ev.auto_pass) {
    const a = ev.auto_pass;
    return `AUTO-PASS docs-only PR${ev.reason === "non_code_docs_only" ? " (non-code task)" : ""} @${short(a.head_sha)}` +
      (a.kind === "docs_only_merged" ? ` (merged ${short(a.merge_sha ?? a.head_sha)})` : "") +
      (typeof a.files_count === "number" ? ` · ${a.files_count} file(s)` : "");
  }
  return summarizeGate(ev.subtasks ?? []);
}

const GATE_DETAIL: Record<string, string> = {
  subtasks_open: "Reviewer tests-and-conflicts check and Tester qa-testing subtasks must be done before the parent can be closed.",
  subtasks_cancelled: "A Reviewer/Tester check on a task with a PR was cancelled by an agent — reopen it and record a verdict. Only a human cancel from Cockpit waives a check.",
  non_code_task_code_pr: "This task is non-code (deliverable/SOW tag, SOW title, or a non-code desk) but its PR is not docs-only — remove the non-code marker and re-claim so the PR check gate mints.",
  head_sha_mismatch: "Recorded check SHAs (or a human waiver's PR head) do not match the PR's current head SHA — re-run the checks on the new head, or reopen the check and waive it again at this head.",
  gate_not_applied: "The pr-check-gate workflow did not create the check subtasks for this task — refusing to close.",
  gate_runtime_unresolved: "The CPO or QA runtime could not be resolved — refusing to close.",
  gate_unavailable: "The PR check gate could not be evaluated — refusing to close.",
};

/** Refusal payload for task_request_close — same shape as the other blocked[] entries. */
export function gateBlockedEntry(
  task: { id: string; short_id: string | null },
  ev: GateEvaluation,
): Record<string, unknown> {
  return {
    task_id: task.id,
    short_id: task.short_id,
    mode: "blocked",
    reason: ev.blocked_reason,
    detail: ev.detail ?? GATE_DETAIL[ev.blocked_reason ?? ""] ?? "PR check gate not satisfied.",
    gate: summarizeGate(ev.subtasks),
    subtasks: ev.subtasks,
  };
}
