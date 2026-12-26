// T####### — work-item check-in contract: pure, import-free helpers shared by the
// `work_item_checkin` MCP tool and the agent lock on direct task-status tools.
// Skill: (internal agent config) Keep this module dependency-free so
// Node 22 can import it directly in tests.

export const CHECKIN_OUTCOMES: Readonly<Record<string, readonly string[]>> = {
  build: ["submitted", "blocked"],
  "task-qa": ["pass", "fail"],
  "task-review": ["approve", "reject", "needs_joe"],
  "cos-escalation": ["unblocked", "needs_joe", "cancel"],
};

export const ALL_CHECKIN_OUTCOMES: readonly string[] = [
  "submitted", "blocked", "pass", "fail", "approve", "reject", "unblocked", "needs_joe", "cancel",
];

/** Direct status-writing tools agents may no longer call; Cockpit/the operator keep them. */
export const AGENT_LOCKED_STATUS_TOOLS: ReadonlySet<string> = new Set([
  "task_complete",
  "task_request_close",
  "task_review_verdict",
  "task_move_to_verify",
  "task_start",
  "task_stuck",
  "task_escalate",
  "task_escalation_resolve",
]);

/** A PAT caller, or any caller with a declared/bound runtime, is an agent. OAuth with no runtime is human. */
export function isAgentCaller(
  o: { patId?: string | null; actorRuntimeId?: string | null; boundRuntimeId?: string | null },
): boolean {
  return Boolean(o.patId) || Boolean(o.actorRuntimeId) || Boolean(o.boundRuntimeId);
}

const INSTEAD: Record<string, string> = {
  task_complete: "check in the work item with outcome `submitted`",
  task_request_close: "check in the work item with outcome `submitted`",
  task_review_verdict: "check in the work item with outcome `pass`/`fail` (QA) or `approve`/`reject`/`needs_joe` (review)",
  task_move_to_verify: "check in the work item with outcome `pass`/`fail` (QA) or `approve`/`reject`/`needs_joe` (review)",
  task_stuck: "check in the work item with outcome `blocked`",
  task_escalate: "check in the work item with outcome `blocked`",
  task_escalation_resolve: "check in the escalation work item with outcome `unblocked`, `needs_joe` or `cancel`",
  task_start: "claim with task_pickup / task_claim_work_item (that claim moves todo to doing)",
};

export function agentStatusWriteRefusal(tool: string): {
  ok: false; error: "use_work_item_checkin"; tool: string; message: string;
} {
  const instead = INSTEAD[tool] ?? "check in the work item with work_item_checkin";
  return {
    ok: false,
    error: "use_work_item_checkin",
    tool,
    message:
      `${tool} is Cockpit/human-only (T#######): agents never set task status. Instead ${instead} ` +
      `via work_item_checkin(work_item_id, outcome, note, evidence). See skill \`work-item-checkin\`.`,
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type NormalizedCheckinArgs =
  | { ok: true; work_item_id: string; outcome: string; note: string | null; evidence: Record<string, unknown> | null }
  | { ok: false; error: "invalid_arguments"; message: string };

export function normalizeCheckinArgs(args: Record<string, unknown> | null | undefined): NormalizedCheckinArgs {
  const bad = (message: string): NormalizedCheckinArgs => ({ ok: false, error: "invalid_arguments", message });
  const a = args ?? {};
  const wid = typeof a.work_item_id === "string" ? a.work_item_id.trim() : "";
  if (!UUID_RE.test(wid)) return bad("work_item_id must be a uuid");
  const outcome = typeof a.outcome === "string" ? a.outcome.trim().toLowerCase() : "";
  if (!outcome) return bad("outcome is required");
  if (!ALL_CHECKIN_OUTCOMES.includes(outcome)) {
    return bad(`outcome must be one of ${ALL_CHECKIN_OUTCOMES.join(" | ")}`);
  }
  let note: string | null = null;
  if (a.note != null) {
    if (typeof a.note !== "string") return bad("note must be a string");
    note = a.note.trim() || null;
  }
  let evidence: Record<string, unknown> | null = null;
  if (a.evidence != null) {
    if (typeof a.evidence !== "object" || Array.isArray(a.evidence)) return bad("evidence must be an object");
    evidence = a.evidence as Record<string, unknown>;
  }
  return { ok: true, work_item_id: wid, outcome, note, evidence };
}
