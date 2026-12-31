/** Shared execution summary types (T####### A-ui). Mirrors §3.1 / §2.5 RPC JSON. */

export const ORIGIN_KINDS = [
  "ad_hoc",
  "goose_proposal",
  "wiki_proposal",
  "human_instant",
  "workflow_run",
  "workflow_step",
  "trigger_action",
  "routine_occurrence",
  "routine_event",
  "scheduled_definition",
  "scheduled_fire",
  "escalation",
  "system_relay",
  "session_record",
  "unattributed",
  "legacy_unknown",
] as const;

export type OriginKind = (typeof ORIGIN_KINDS)[number];

export const TASK_STAGES = [
  "backlog",
  "todo",
  "doing",
  "qa",
  "review",
  "stuck",
  "done",
  "cancelled",
] as const;

export type TaskStage = (typeof TASK_STAGES)[number];

export const NEXT_ACTOR_KINDS = ["human", "runtime", "cos", "system"] as const;
export type NextActorKind = (typeof NEXT_ACTOR_KINDS)[number];

export const BLOCKER_KINDS = [
  "dependency",
  "escalation",
  "route",
  "final_review",
  "start_authority",
] as const;
export type BlockerKind = (typeof BLOCKER_KINDS)[number];

export const PERMITTED_ACTIONS = [
  "message",
  "request_promote",
  "reassign",
  "cancel",
  "override",
  "close",
  "open_decision",
  "view_pr",
] as const;
export type PermittedAction = (typeof PERMITTED_ACTIONS)[number];

export const TASK_VIEW_IDS = ["all", "mine", "blocked", "needs_me", "upcoming"] as const;
export type TaskViewId = (typeof TASK_VIEW_IDS)[number];

export const HISTORY_KINDS = [
  "status_change",
  "reassignment",
  "field_change",
  "checkin",
  "work_item",
  "comment",
  "approval",
  "pr",
  "scope_revision",
  "guard_event",
] as const;
export type HistoryKind = (typeof HISTORY_KINDS)[number];

export type ActorRef = {
  type: string;
  id: string;
  label: string;
};

export type ProjectRef = {
  id: string;
  name: string;
  type: string;
};

export type OriginRef = {
  kind: OriginKind | string;
  ref: Record<string, unknown>;
  declared: boolean;
  verified: boolean;
};

export type StartAuthorityRef = {
  authorized: boolean;
  basis: string;
  evidence_ref?: Record<string, unknown>;
};

export type LeaseRef = {
  work_item_id: string;
  holder: string;
  last_heartbeat_at: string | null;
  expires_at: string | null;
  stale: boolean;
  generation: number;
};

export type FindingsLatestRef = {
  stage: string;
  outcome: string;
  at: string;
  summary: string;
};

export type BlockerRef = {
  kind: BlockerKind | string;
  ref: string;
  next_actor: NextActorRef | null;
  since: string;
};

export type NextActorRef = {
  kind: NextActorKind | string;
  id: string | null;
  label: string;
  reason?: string;
};

export type PendingDecisionRef = {
  approval_id: string;
  item_type: string;
};

export type FreshnessRef = {
  computed_at: string;
  sources_max_updated_at: string | null;
  history_complete: boolean;
  unavailable: string[];
};

export type ExecSummary = {
  task_id: string;
  short_id: string;
  title: string;
  project: ProjectRef | null;
  origin: OriginRef;
  start_authority: StartAuthorityRef;
  stage: TaskStage;
  assignee: ActorRef | null;
  delivery_owner: ActorRef | null;
  lease: LeaseRef | null;
  scope_revision: number;
  attempts_count: number;
  findings_latest: FindingsLatestRef | null;
  blockers: BlockerRef[];
  evidence_counts: Record<string, number>;
  pending_decisions: PendingDecisionRef[];
  next_actor: NextActorRef | null;
  expected_steps: string[];
  permitted_actions: PermittedAction[];
  freshness: FreshnessRef;
};

export type FinalReviewRef = {
  required: boolean;
  satisfied: boolean;
  reviewer: ActorRef | null;
  hold_reason: string | null;
};

export type ExecDetail = ExecSummary & {
  attempts: unknown[];
  findings: unknown[];
  evidence: unknown[];
  scope_revisions: unknown[];
  final_review: FinalReviewRef;
};

export type HistoryItem = {
  id: string;
  at: string;
  kind: HistoryKind | string;
  actor: ActorRef;
  summary: string;
  ref: Record<string, unknown>;
};

export type HistoryPage = {
  found: boolean;
  items: HistoryItem[];
  next_cursor: { before_at: string; before_id: string } | null;
  complete: boolean;
};

export type SummariesResponse = {
  summaries: ExecSummary[];
  missing: string[];
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function num(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function bool(v: unknown, fallback = false): boolean {
  return typeof v === "boolean" ? v : fallback;
}

function strArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string");
}

function parseActor(v: unknown): ActorRef | null {
  if (!isRecord(v)) return null;
  return {
    type: str(v.type),
    id: str(v.id),
    label: str(v.label),
  };
}

function parseOrigin(v: unknown): OriginRef {
  if (!isRecord(v)) {
    return {
      kind: "legacy_unknown",
      ref: {},
      declared: false,
      verified: false,
    };
  }
  return {
    kind: str(v.kind) || "legacy_unknown",
    ref: isRecord(v.ref) ? v.ref : {},
    declared: bool(v.declared),
    verified: bool(v.verified),
  };
}

function parseStartAuthority(v: unknown): StartAuthorityRef {
  if (!isRecord(v)) {
    return { authorized: false, basis: "promotion_missing" };
  }
  const out: StartAuthorityRef = {
    authorized: bool(v.authorized),
    basis: str(v.basis) || "promotion_missing",
  };
  if (isRecord(v.evidence_ref)) out.evidence_ref = v.evidence_ref;
  return out;
}

function parseLease(v: unknown): LeaseRef | null {
  if (!isRecord(v)) return null;
  return {
    work_item_id: str(v.work_item_id),
    holder: str(v.holder),
    last_heartbeat_at: v.last_heartbeat_at == null ? null : str(v.last_heartbeat_at),
    expires_at: v.expires_at == null ? null : str(v.expires_at),
    stale: bool(v.stale),
    generation: num(v.generation),
  };
}

function parseFindingsLatest(v: unknown): FindingsLatestRef | null {
  if (!isRecord(v)) return null;
  return {
    stage: str(v.stage),
    outcome: str(v.outcome),
    at: str(v.at),
    summary: str(v.summary),
  };
}

function parseNextActor(v: unknown): NextActorRef | null {
  if (!isRecord(v)) return null;
  const out: NextActorRef = {
    kind: str(v.kind) || "human",
    id: v.id == null ? null : str(v.id),
    label: str(v.label),
  };
  if (typeof v.reason === "string") out.reason = v.reason;
  return out;
}

function parseBlockers(v: unknown): BlockerRef[] {
  if (!Array.isArray(v)) return [];
  const out: BlockerRef[] = [];
  for (const row of v) {
    if (!isRecord(row)) continue;
    out.push({
      kind: str(row.kind) || "dependency",
      ref: str(row.ref),
      next_actor: parseNextActor(row.next_actor),
      since: str(row.since),
    });
  }
  return out;
}

function parsePendingDecisions(v: unknown): PendingDecisionRef[] {
  if (!Array.isArray(v)) return [];
  const out: PendingDecisionRef[] = [];
  for (const row of v) {
    if (!isRecord(row)) continue;
    out.push({
      approval_id: str(row.approval_id),
      item_type: str(row.item_type),
    });
  }
  return out;
}

function parsePermittedActions(v: unknown): PermittedAction[] {
  const raw = strArray(v);
  const out: PermittedAction[] = [];
  for (const a of raw) {
    if ((PERMITTED_ACTIONS as readonly string[]).includes(a)) {
      out.push(a as PermittedAction);
    }
  }
  return out;
}

function parseFreshness(v: unknown): FreshnessRef {
  if (!isRecord(v)) {
    return {
      computed_at: "",
      sources_max_updated_at: null,
      history_complete: true,
      unavailable: [],
    };
  }
  return {
    computed_at: str(v.computed_at),
    sources_max_updated_at:
      v.sources_max_updated_at == null ? null : str(v.sources_max_updated_at),
    history_complete: bool(v.history_complete, true),
    unavailable: strArray(v.unavailable),
  };
}

function parseStage(v: unknown): TaskStage {
  const s = str(v);
  if ((TASK_STAGES as readonly string[]).includes(s)) return s as TaskStage;
  return "backlog";
}

function parseProject(v: unknown): ProjectRef | null {
  if (!isRecord(v)) return null;
  return {
    id: str(v.id),
    name: str(v.name),
    type: str(v.type),
  };
}

function parseEvidenceCounts(v: unknown): Record<string, number> {
  if (!isRecord(v)) return {};
  const out: Record<string, number> = {};
  for (const [k, val] of Object.entries(v)) {
    if (typeof val === "number" && Number.isFinite(val)) out[k] = val;
  }
  return out;
}

export function parseExecSummary(raw: unknown): ExecSummary | null {
  if (!isRecord(raw)) return null;
  const taskId = str(raw.task_id);
  if (!taskId) return null;
  return {
    task_id: taskId,
    short_id: str(raw.short_id),
    title: str(raw.title),
    project: parseProject(raw.project),
    origin: parseOrigin(raw.origin),
    start_authority: parseStartAuthority(raw.start_authority),
    stage: parseStage(raw.stage),
    assignee: parseActor(raw.assignee),
    delivery_owner: parseActor(raw.delivery_owner),
    lease: parseLease(raw.lease),
    scope_revision: num(raw.scope_revision, 1),
    attempts_count: num(raw.attempts_count),
    findings_latest: parseFindingsLatest(raw.findings_latest),
    blockers: parseBlockers(raw.blockers),
    evidence_counts: parseEvidenceCounts(raw.evidence_counts),
    pending_decisions: parsePendingDecisions(raw.pending_decisions),
    next_actor: parseNextActor(raw.next_actor),
    expected_steps: strArray(raw.expected_steps),
    permitted_actions: parsePermittedActions(raw.permitted_actions),
    freshness: parseFreshness(raw.freshness),
  };
}

export function parseExecSummariesPayload(
  raw: unknown,
): SummariesResponse | null {
  if (!isRecord(raw)) return null;
  const summaries: ExecSummary[] = [];
  if (Array.isArray(raw.summaries)) {
    for (const row of raw.summaries) {
      const s = parseExecSummary(row);
      if (s) summaries.push(s);
    }
  }
  return {
    summaries,
    missing: strArray(raw.missing),
  };
}

function parseFinalReview(v: unknown): FinalReviewRef {
  if (!isRecord(v)) {
    return { required: false, satisfied: true, reviewer: null, hold_reason: null };
  }
  return {
    required: bool(v.required),
    satisfied: bool(v.satisfied),
    reviewer: parseActor(v.reviewer),
    hold_reason: v.hold_reason == null ? null : str(v.hold_reason),
  };
}

export function parseExecDetail(raw: unknown): ExecDetail | null {
  const base = parseExecSummary(raw);
  if (!base || !isRecord(raw)) return null;
  return {
    ...base,
    attempts: Array.isArray(raw.attempts) ? raw.attempts : [],
    findings: Array.isArray(raw.findings) ? raw.findings : [],
    evidence: Array.isArray(raw.evidence) ? raw.evidence : [],
    scope_revisions: Array.isArray(raw.scope_revisions) ? raw.scope_revisions : [],
    final_review: parseFinalReview(raw.final_review),
  };
}

export function parseHistoryItem(raw: unknown): HistoryItem | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  const at = str(raw.at);
  if (!id || !at) return null;
  const actor = parseActor(raw.actor);
  return {
    id,
    at,
    kind: str(raw.kind) || "field_change",
    actor: actor ?? { type: "unknown", id: "", label: "Unknown" },
    summary: str(raw.summary),
    ref: isRecord(raw.ref) ? raw.ref : {},
  };
}

export function parseHistoryPage(raw: unknown): HistoryPage | null {
  if (!isRecord(raw)) return null;
  const items: HistoryItem[] = [];
  if (Array.isArray(raw.items)) {
    for (const row of raw.items) {
      const item = parseHistoryItem(row);
      if (item) items.push(item);
    }
  }
  let next_cursor: HistoryPage["next_cursor"] = null;
  if (isRecord(raw.next_cursor)) {
    const before_at = str(raw.next_cursor.before_at);
    const before_id = str(raw.next_cursor.before_id);
    if (before_at && before_id) next_cursor = { before_at, before_id };
  }
  return {
    found: bool(raw.found, false),
    items,
    next_cursor,
    complete: bool(raw.complete, true),
  };
}

export function isPermittedAction(v: unknown): v is PermittedAction {
  return (
    typeof v === "string" &&
    (PERMITTED_ACTIONS as readonly string[]).includes(v)
  );
}

export function isTaskViewId(v: unknown): v is TaskViewId {
  return typeof v === "string" && (TASK_VIEW_IDS as readonly string[]).includes(v);
}