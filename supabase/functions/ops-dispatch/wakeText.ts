/**
 * Pure builder for the Claude CCR/CCMA wake payload.
 *
 * CCR `/fire` accepts a freeform `text` field only — no arbitrary JSON — so every
 * field the routine needs has to be rendered into that string. Job NAME is not the
 * command: `chytr-mcp-oauth-mvp` runs `/ops-fleet`, so the name alone left the
 * routine guessing. Each bound job is rendered with its
 * `ops.job_definitions.command`.
 *
 * Per-note dispatch (2026-07-29): a job wake may carry a specific `work_item_id`
 * (plus `source_kind` + `source_ref` for context — the activity id, for
 * meeting-ingest-note). Without this, a directly-dispatched routine has no way
 * to know which unit to claim (it would fall back to hunting via
 * ops.job_definitions and correctly exit if the poll didn't leave a pending
 * item behind). Rendered inline under each job so multi-job wakes stay
 * unambiguous.
 *
 * Kept import-free and side-effect-free so it can be reasoned about (and diffed)
 * without the Deno/Supabase runtime.
 */

const CHECKIN_TAIL = "Never set task status yourself. Contract: skill work-item-checkin.";

/** Default desk-pickup preamble prepended when a task names a routine command.
 * T#######: ends in the single `work_item_checkin` call; Cockpit owns every status move. */
export const DESK_PICKUP_PREAMBLE = [
  "Desk pickup: you were woken because a desk task flipped to todo.",
  "(1) Call work_clock_in on the work_item_id below.",
  "(2) Immediately work_set_session(work_item_id, repo, branch, session_url, session_kind).",
  "(2b) Call agent_bus_subscribe(agent_id=<this runtime_id>, session_key=<bc-… or work_item_id>, work_item_id) then agent_bus_inbox(agent_id) for bus mail (MCP agents: inbox-on-wake is DoD receive; Realtime is for long-lived runtimes). The inbox returns only unacked receipts. Call agent_bus_ack on every item it returns once you have read it, including notices about other tasks (an unacked receipt stays open and trips the >24h stale-receipt alert). Bounce notices for your own task are auto-acked when you claim it; the findings are in the work item brief.",
  "(3) Call task_claim_work_item with that SAME work_item_id — required; only this moves todo→doing.",
  "(4) Read the task (ops.work_items.ref = task id). Then run the routine command named below, if one is named; otherwise do the task as written.",
  "(4b) If the job below carries a `bounced=` line, QA failed or the reviewer rejected your last submission and the task came back through todo: read the findings in the work item's `brief` (work_status) and fix on the SAME branch and the SAME PR.",
  "(5) Check in: work_item_checkin(work_item_id, outcome=submitted, note, evidence={pr_url, head_sha}) — or evidence={no_pr: true, summary} for a task with no code. If you are blocked: work_item_checkin(work_item_id, outcome=blocked, note=<the specific ask>) and end the session.",
  "Never call work_clock_out for this ticket; the check-in closes it. " + CHECKIN_TAIL,
  "Do not hunt other work.",
].join(" ");

/** Claim-aware variant (T####### P1): step (3) redeems the dispatch nonce via task_pickup. */
export const DESK_PICKUP_PREAMBLE_CLAIM = DESK_PICKUP_PREAMBLE.replace(
  "(3) Call task_claim_work_item with that SAME work_item_id — required; only this moves todo→doing.",
  "(3) Call task_pickup with work_item_id and claim_nonce; keep the returned claim.secret; " +
    "never paste claim values into comments, PRs or Bus messages.",
);

/** T#######: work-item kinds of a QA-runtime ticket. `task-qa` is current; `task-verify`
 * (T#######) is accepted for tickets minted before the rename. */
export const QA_WORK_ITEM_KINDS = new Set(["task-qa", "task-verify"]);

/** T####### / T####### / T#######: wake for the QA runtime of a task (work item kind `task-qa`).
 * Not an assignee pickup. QA runs BEFORE review: doing -> QA -> review -> close card. */
export const QA_PREAMBLE = [
  "QA wake: a task you are the QA runtime for was submitted and entered status `qa` (QA runs before review).",
  "(1) Call work_clock_in on the work_item_id below (kind task-qa).",
  "(2) work_set_session(work_item_id, repo, branch, session_url, session_kind), then agent_bus_subscribe + agent_bus_inbox.",
  "(3) Do NOT claim the task (no task_pickup / task_claim_work_item) — it is not yours to build; Cockpit moves it after your check-in.",
  "(4) Read the task (source_ref) and run qa-testing on the qa-env against the linked PR; check the OUTCOME against the task's done-means. A scoped or partial run is not a pass: if any acceptance leg is still owed (for example a browser check), do not check in `pass` — finish the leg, or check in `fail` with a note starting \"incomplete: <legs owed>\".",
  "(5) Upload your results to Cockpit: file_reserve → file_commit → file_link (entity task) for each screenshot/log.",
  "(6) Check in: work_item_checkin(work_item_id, outcome=pass|fail, note (the findings — required on fail), evidence={head_sha, results, file_ids}).",
  "Never call work_clock_out for this ticket; the check-in closes it. " + CHECKIN_TAIL,
  "Do not hunt other work.",
].join(" ");

/** @deprecated T####### — renamed to QA_PREAMBLE (the `verify` stage is now `qa`). */
export const VERIFY_PREAMBLE = QA_PREAMBLE;

/** T#######: wake for the reviewer runtime (work item kind `task-review`). */
export const REVIEW_PREAMBLE = [
  "Review wake: a task you are the reviewer for entered status `review`.",
  "(1) Call work_clock_in on the work_item_id below (kind task-review).",
  "(2) work_set_session(work_item_id, repo, branch, session_url, session_kind), then agent_bus_subscribe + agent_bus_inbox.",
  "(3) Do NOT claim the task (no task_pickup / task_claim_work_item) — it is not yours to build.",
  "(4) Load and run the skill `task-review`: read the task, every comment, the PR diff, the QA verdict and the qa-env state (source_ref is the task); run its eight checks; post the review on the task as a comment in the skill's section-4 format.",
  "(5) Check in: work_item_checkin(work_item_id, outcome=approve|reject|needs_joe, note, evidence={head_sha, results}). reject goes back to the builder by default; pass evidence.return_to=\"qa\" when only QA is incomplete. Use needs_joe (note = the decision for the operator + your recommendation) when a business decision is needed or you are not independent of the work.",
  "Never call work_clock_out for this ticket; the check-in closes it. " + CHECKIN_TAIL,
  "Do not hunt other work.",
].join(" ");

/** @deprecated T####### — the `task-fix` kind is retired: nothing mints it. A QA fail / review
 * reject now sends the task to `todo`, and the fix is an ordinary desk pickup of the task's
 * own work item (its `brief` carries the findings; see `bounceFromBrief`). This preamble is
 * kept only for a task-fix ticket minted before the change. */
export const FIX_PREAMBLE = [
  "Fix wake: QA or the reviewer failed your submission. The task is already `doing`.",
  "(1) Call work_clock_in on the work_item_id below (kind task-fix; the ref is in the wake).",
  "(2) work_set_session(work_item_id, repo, branch, session_url, session_kind), then agent_bus_subscribe + agent_bus_inbox.",
  "(3) Do NOT call task_pickup or task_claim_work_item — the task is already claimed and in `doing`.",
  "(4) Read the findings: the work item's `brief` (via work_status) and the newest comment on the task. Fix on the SAME branch and the SAME PR.",
  "(5) Check in: work_item_checkin(work_item_id, outcome=submitted, note (what you changed), evidence={pr_url, head_sha=<the new head SHA>}). If you are blocked: outcome=blocked with the ask as the note.",
  "Never call work_clock_out for this ticket; the check-in closes it. " + CHECKIN_TAIL,
  "Do not hunt other work.",
].join(" ");

/** T#######: work-item kind `task-message` — a fresh run woken to handle messages for a task. */
export const MESSAGE_WORK_ITEM_KIND = "task-message";

export const MESSAGE_PREAMBLE = [
  "Message wake: You were woken to handle messages for this task.",
  "work_clock_in on the work item, work_set_session, read the messages (they are in the work item brief under `messages` and are also returned as `pending_messages` on your first tool call),",
  "act on them on the task's existing branch/PR (do not open a second PR; do not change task status),",
  "call message_ack with the message ids and your work_item_id, then work_clock_out done.",
  "Do not hunt other work.",
].join(" ");

/** Messages carried in a work item's brief (`brief.messages`), as rendered into the wake. */
export type WakeMessage = { id: string; from: string; body: string };

/** Pure: normalise `brief.messages` into WakeMessage[] (ignores malformed entries). Empty when absent. */
export function messagesFromBrief(brief: unknown): WakeMessage[] {
  if (!brief || typeof brief !== "object") return [];
  const raw = (brief as { messages?: unknown }).messages;
  if (!Array.isArray(raw)) return [];
  const out: WakeMessage[] = [];
  for (const m of raw) {
    if (!m || typeof m !== "object") continue;
    const r = m as Record<string, unknown>;
    const id = r.id != null ? String(r.id) : "";
    const body = typeof r.body === "string" ? r.body : "";
    if (!id || !body) continue;
    const from = typeof r.from === "string" && r.from
      ? r.from
      : typeof r.from_label === "string" && r.from_label
      ? r.from_label
      : r.from_runtime_id != null
      ? String(r.from_runtime_id)
      : "unknown";
    out.push({ id, from, body });
  }
  return out;
}

const ESCALATION_CLAIM_STEP =
  "(3) Claim it as a normal task: task_claim_work_item with that SAME work_item_id (only that moves it to doing).";
const ESCALATION_CLAIM_STEP_NONCE =
  "(3) Claim it as a normal task: task_pickup with work_item_id and claim_nonce; keep the returned claim.secret; " +
  "never paste claim values into comments, PRs or Bus messages.";

/** T#######: wake for the CoS on an escalation subtask (kind `cos-escalation`). */
export const ESCALATION_PREAMBLE = [
  "Escalation wake: a task was blocked or failed repeatedly and was escalated to you as a subtask.",
  "(1) Call work_clock_in on the work_item_id below.",
  "(2) work_set_session(work_item_id, repo, branch, session_url, session_kind), then agent_bus_subscribe + agent_bus_inbox.",
  ESCALATION_CLAIM_STEP,
  "(4) Read the escalation and its parent task. Resolve it, reassign it, or split the parent — or decide it needs the operator.",
  "(5) Check in: work_item_checkin(work_item_id, outcome=unblocked|needs_joe|cancel, note (the resolution, the question for the operator, or the reason)).",
  "Never call work_clock_out for this ticket; the check-in closes it. " + CHECKIN_TAIL,
  "Do not hunt other work.",
].join(" ");

const ESCALATION_PREAMBLE_CLAIM = ESCALATION_PREAMBLE.replace(ESCALATION_CLAIM_STEP, ESCALATION_CLAIM_STEP_NONCE);

/** Check-in kinds (the wake kind Cockpit's work_item_checkin switches on). */
export type CheckinKind = "task" | "task-fix" | "task-qa" | "task-review" | "cos-escalation";

const CHECKIN_OUTCOMES: Record<CheckinKind, string[]> = {
  task: ["submitted", "blocked"],
  "task-fix": ["submitted", "blocked"],
  "task-qa": ["pass", "fail"],
  "task-review": ["approve", "reject", "needs_joe"],
  "cos-escalation": ["unblocked", "needs_joe", "cancel"],
};

/** Normalise a work-item / wake kind to a check-in kind, or null for run-log lanes. */
export function checkinKindFor(kind: string | null | undefined): CheckinKind | null {
  if (!kind) return null;
  if (kind === "task-verify") return "task-qa";
  return kind in CHECKIN_OUTCOMES ? (kind as CheckinKind) : null;
}

/** The `checkin` block carried in non-Claude JSON bodies. Null when the kind has no check-in. */
export function checkinForKind(kind: string | null | undefined) {
  const k = checkinKindFor(kind);
  if (!k) return null;
  return {
    tool: "work_item_checkin",
    contract_skill: "work-item-checkin",
    kind: k,
    outcomes: [...CHECKIN_OUTCOMES[k]],
  };
}

/**
 * Pure: the preamble for a wake kind. `claim` swaps the claim step to the nonce variant
 * (kinds that claim as a task: build + escalation). Null for kinds with no preamble.
 */
export function preambleForKind(
  kind: string | null | undefined,
  opts: { claim?: boolean } = {},
): string | null {
  if (kind === MESSAGE_WORK_ITEM_KIND) return MESSAGE_PREAMBLE;
  const k = checkinKindFor(kind);
  switch (k) {
    case "task-qa":
      return QA_PREAMBLE;
    case "task-review":
      return REVIEW_PREAMBLE;
    case "task-fix":
      return FIX_PREAMBLE;
    case "cos-escalation":
      return opts.claim ? ESCALATION_PREAMBLE_CLAIM : ESCALATION_PREAMBLE;
    case "task":
      return opts.claim ? DESK_PICKUP_PREAMBLE_CLAIM : DESK_PICKUP_PREAMBLE;
    default:
      return null;
  }
}

/** Standing closing line: which checkout each lane uses. */
export const CHECKOUT_LINE =
  "Task, QA, review and escalation tickets end with work_item_checkin (its evidence carries the pointers: " +
  "pr_url, head_sha, file_ids); run-log lanes with no task end with work_clock_out carrying log_path / " +
  "commit_sha / pr_url plus session_url.";

/** T#######: the fix brief of a bounced task, as carried in a wake. */
export type WakeBounce = {
  count: number;
  stage: string | null;
  prUrl: string | null;
  branch: string | null;
  findings: string | null;
};

const BOUNCE_FINDINGS_MAX = 600;

/** Pure: ops.work_items.brief -> the wake's bounce block, or null when the brief is not a
 * bounce fix brief. Accepts the JSON-body shape too (`pr_url`), so callBody.bounce round-trips. */
export function bounceFromBrief(brief: unknown): WakeBounce | null {
  if (!brief || typeof brief !== "object") return null;
  const b = brief as Record<string, unknown>;
  if (b.kind !== "bounce_fix") return null;
  const count = Number(b.bounce_count);
  if (!Number.isFinite(count) || count < 1) return null;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return {
    count,
    stage: str(b.from_stage),
    prUrl: str(b.pr_url),
    branch: str(b.branch),
    findings: str(b.findings),
  };
}

/** Pure: the `bounced=` lines for one job. Findings are flattened to one line and capped;
 * the full text is in the work item brief. */
export function bounceLines(bounce: WakeBounce | null | undefined): string[] {
  if (!bounce) return [];
  const stage = bounce.stage === "qa" ? "QA" : bounce.stage === "review" ? "review" : "a gate";
  const lines = [
    `   bounced=#${bounce.count} from ${stage} — rework, not a new build. Full findings: work_status(work_item_id).brief`,
  ];
  if (bounce.prUrl) lines.push(`   bounce_pr_url=${bounce.prUrl}`);
  if (bounce.branch) lines.push(`   bounce_branch=${bounce.branch}`);
  if (bounce.findings) {
    const flat = bounce.findings.replace(/\s+/g, " ");
    lines.push(
      `   bounce_findings=${flat.length > BOUNCE_FINDINGS_MAX ? flat.slice(0, BOUNCE_FINDINGS_MAX) + "…" : flat}`,
    );
  }
  return lines;
}

export type WakeJob = {
  name: string;
  /** ops.routines.command, e.g. "/desk-pickup". Null when unresolvable. */
  command: string | null;
  /** The claim ticket this specific job wake is for (per-note dispatch, 2026-07-29).
   * Present iff the caller of ops-dispatch passed a work_item_id for this job. */
  workItemId?: string | null;
  /** The work item's source_kind (e.g. "meeting_note") — context for the agent. */
  sourceKind?: string | null;
  /** The work item's source_ref (e.g. the activities.id for a meeting_note). */
  sourceRef?: string | null;
  /** Scheduled routine slash-command to run after the pickup preamble. */
  routineCommand?: string | null;
  taskId?: string | null;
  /** Single-use dispatch claim nonce (cn_…). Only ever set on the singly-dispatched
   * task job (T####### P1); other jobs in a multi-job wake never carry one. */
  claimNonce?: string | null;
  /** ops.work_items.kind of the dispatched ticket (e.g. `task-qa`). */
  workItemKind?: string | null;
  /** T#######: set when the task's work item was re-opened after a QA fail / review reject
   * (work item `brief.kind = bounce_fix`). Rendered as `bounced=` lines under the job. */
  bounce?: WakeBounce | null;
  /** T#######: wake kind when it differs from the real work-item kind (an escalation
   * subtask's ticket is work-item kind `task` but check-in kind `cos-escalation`). */
  checkinKind?: string | null;
  /** T#######: messages from the work item's `brief.messages` (id, from, body). Rendered for ANY kind. */
  messages?: WakeMessage[] | null;
};

/** Non-build kinds win (a QA/review/fix/escalation ticket never gets the build preamble);
 * then a task ticket or any routine command gets the build preamble; else the generic line. */
function pickPreamble(jobs: WakeJob[], anyRoutine: boolean, anyClaim: boolean): string {
  // T#######: a task-message ticket is not a check-in kind and never gets the build preamble.
  if (jobs.some((j) => (j.checkinKind ?? j.workItemKind) === MESSAGE_WORK_ITEM_KIND)) {
    return MESSAGE_PREAMBLE;
  }
  const kindOf = (j: WakeJob) => checkinKindFor(j.checkinKind ?? j.workItemKind);
  for (const j of jobs) {
    const k = kindOf(j);
    if (k && k !== "task") return preambleForKind(k, { claim: !!j.claimNonce })!;
  }
  if (jobs.some((j) => kindOf(j) === "task") || anyRoutine) {
    return preambleForKind("task", { claim: anyClaim })!;
  }
  return "ops-heartbeat wake: one wake for this agent runtime.";
}

export function buildWakeText(input: {
  runtimeId: string;
  runtimeName: string;
  tickAt: string;
  /** Work-spine threading (W3-C): the dispatched job's project
   * (ops.job_definitions.project_id → public.projects). Null when the job is
   * unassigned or the DB predates 20260729001500. */
  projectId?: string | null;
  projectName?: string | null;
  jobs: WakeJob[];
}): string {
  const jobLines: string[] = [];
  for (let i = 0; i < input.jobs.length; i++) {
    const job = input.jobs[i]!;
    const idx = i + 1;
    // Header line: name → command (or unresolved note).
    const runCmd = job.routineCommand || job.command;
    jobLines.push(
      runCmd
        ? `${idx}. ${job.name} → run ${runCmd}`
        : `${idx}. ${job.name} (command unresolved — look it up in ops.routines)`,
    );
    if (job.routineCommand) {
      jobLines.push(`   routine_command=${job.routineCommand}`);
    }
    if (job.taskId) {
      jobLines.push(`   task_id=${job.taskId}`);
    }
    // Per-note extension: if a specific work item is passed, render it inline so
    // the routine's step-1 work_clock_in can claim the exact unit (no hunting).
    if (job.workItemId) {
      const bits = [`work_item_id=${job.workItemId}`];
      if (job.sourceKind) bits.push(`source_kind=${job.sourceKind}`);
      if (job.sourceRef) bits.push(`source_ref=${job.sourceRef}`);
      if (job.claimNonce) bits.push(`claim_nonce=${job.claimNonce}`);
      jobLines.push(`   ${bits.join(" ")}`);
    }
    jobLines.push(...bounceLines(job.bounce));
    // T#######: messages routed to this work item (brief.messages), for ANY kind.
    if (job.workItemId && job.messages && job.messages.length) {
      jobLines.push(`   messages (${job.messages.length}) for work_item_id=${job.workItemId}:`);
      for (const m of job.messages) {
        jobLines.push(`   - message_id=${m.id} from=${m.from}: ${m.body}`);
      }
      jobLines.push(
        `   Act on these, then call message_ack(message_ids=[${job.messages.map((m) => m.id).join(", ")}], ` +
          `work_item_id=${job.workItemId}).`,
      );
    }
  }

  const projectLines = input.projectId
    ? [
      `project_id=${input.projectId}${input.projectName ? ` (${input.projectName})` : ""}`,
    ]
    : [];

  const anyWorkItem = input.jobs.some((j) => !!j.workItemId);
  const anyRoutine = input.jobs.some((j) => !!j.routineCommand);
  const anyClaim = input.jobs.some((j) => !!j.claimNonce);

  return [
    pickPreamble(input.jobs, anyRoutine, anyClaim),
    `runtime_id=${input.runtimeId}`,
    `runtime_name=${input.runtimeName}`,
    `tick_at=${input.tickAt}`,
    ...projectLines,
    "",
    "Bound jobs (run these; Edge will not fire each separately):",
    ...jobLines,
    "",
    "Run the command listed for each job — the job name is NOT always the command.",
    ...(anyWorkItem
      ? [
        "A job with an explicit work_item_id was directly dispatched — claim THAT unit " +
        "(pass work_item_id + source_kind/source_ref to work_clock_in as p_kind derives " +
        "from the row). Do NOT hunt for other work under this same job.",
      ]
      : []),
    "Read Cockpit Queue + ops.routines for rows with this primary_runtime_id.",
    "Skip jobs that are disabled or not due. Do not spawn parallel twins of this routine.",
    ...(input.projectId
      ? [
        "When claiming units (work_clock_in), always pass run_id — the claim derives its " +
        "project from the run's job (expected project_id=" + input.projectId + "). " +
        "Work items for these jobs belong to that project.",
      ]
      : []),
    // Standing session-join lines (2026-08-06 — fleet audit 2026-08-05 found
    // session_url coverage tracked exactly with whether the lane's command
    // file instructed work_set_session: briefs 0/2, meeting-ingest 0/3,
    // validate-mcp 0/2, ops-heartbeat tickets 9/17). Rendered into EVERY wake
    // — not conditioned on anyWorkItem — so a runtime that self-mints its own
    // ticket (no pre-minted work_item_id in this wake) still gets told to
    // stamp the session the moment it has one, and every lane's checkout is
    // told what work_clock_out must carry.
    "Immediately after work_clock_in, call work_set_session(work_item_id, repo, branch, " +
      "session_url=<your session URL>, session_kind).",
    "Then agent_bus_subscribe(agent_id=runtime_id, session_key=<session/bc id or work_item_id>, " +
      "work_item_id) and agent_bus_inbox(agent_id) before other work.",
    CHECKOUT_LINE,
    // Join key = runtime run id (bc-…/session_…). work_set_session stamps
    // ops.work_items.chyt_id + returns chytr_correlation; hooks read
    // .chytr/correlation.json (env CHYTR_* is optional override only).
    "Chytr correlation: after work_set_session, IMMEDIATELY write " +
      "chytr_correlation.write_json to .chytr/correlation.json " +
      "(or printf '%s' '<write_json>' | bash scripts/chytr-stamp-correlation.sh). " +
      "Hooks use that file for conversation_id + cbmain. Do not invent a chytr chyt uuid.",
  ].join("\n");
}

// Note: buildTaskDrainWakeText (a poll-based task-drain wake text builder)
// used to live here — retired 2026-08-01 along with its only caller,
// dispatchTaskDrain in index.ts. See
// (internal design doc)
