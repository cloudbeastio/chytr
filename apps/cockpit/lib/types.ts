import type { CloseAckPr } from "@/lib/closeAckPrs";
export type TaskStatus =
  | "backlog"
  | "todo"
  | "doing"
  | "qa" // T#######: the QA stage (was `verify`), runs BEFORE review; shown as "QA"
  | "review"
  | "stuck"
  | "done"
  | "cancelled";
export type AssigneeType = "user" | "agent_runtime";

export type Task = {
  id: string;
  title: string;
  description: string | null;
  assignee_type: AssigneeType;
  assignee_id: string;
  status: TaskStatus;
  priority: number;
  domain: string;
  project_id: string;
  human_approval_to_close: boolean;
  /** Who verifies this task (T#######). Both null = no verifier. */
  verifier_type?: AssigneeType | null;
  verifier_id?: string | null;
  /** Who reviews this task after QA (T#######; T#######: QA runs first). Both null = no reviewer. */
  reviewer_type?: AssigneeType | null;
  reviewer_id?: string | null;
  due_date?: string | null;
  /** Task is hidden from the default board view while this is in the future.
   * Cleared automatically by a DB trigger on any transition into
   * todo/doing/review/stuck (the trigger does not list qa) — never needs
   * client-side clearing logic. */
  hidden_until?: string | null;
  claimed_by: string | null;
  claimed_at: string | null;
  stuck_reason: string | null;
  close_requested_at: string | null;
  work_item_id: string | null;
  owner_user_id: string;
  created_at: string;
  updated_at: string;
  /** Raw tasks.metadata (task detail reads select *). field_updates is the update history (T#######). */
  metadata?: Record<string, unknown> | null;
  wiki_source_path?: string | null;
  /** Display/reference only — e.g. "T#######". NEVER a foreign key; joins
   * still use `id`. May be absent on a stale payload. */
  short_id?: string | null;
  /** Structured parent link (escalations → blocked task; workflow steps → workflow). */
  parent_task_id?: string | null;
  /** e.g. 'escalation' | 'workflow'; absent/null for ordinary tasks. */
  task_type?: string | null;
};

/** Slim task row for the drawer's parent / child (escalation, subtask) links. */
export type TaskRelative = {
  id: string;
  short_id: string | null;
  title: string;
  status: TaskStatus;
  task_type: string | null;
  /** metadata.escalation (kind/ask/resolution/outcome) — escalation rows only. */
  escalation: Record<string, unknown> | null;
  created_at: string;
};

/** Dispatch mode a project declares for its approved work (§8.3 of
 * (internal design doc)).
 * `instant` runs on the approve-click; `drain` waits for the bound runtime's
 * next scheduled wake. `null` = undeclared — the route is derived from the
 * bound runtime's capability. */
export type DispatchMode = "instant" | "drain";

/** Resolved dispatch route for a task/card — the shape returned by the
 * `project_dispatch_route` RPC. `ok` false means the declared mode cannot
 * currently be honoured and `missing` says exactly what is absent; the card
 * must say so rather than promising a dispatch that will not happen. */
export type DispatchRoute = {
  ok: boolean;
  project_id: string | null;
  project_name: string | null;
  declared_mode: DispatchMode | null;
  mode: DispatchMode | null;
  mode_source: "declared" | "derived" | "none";
  runtime_id: string | null;
  runtime_name: string | null;
  runtime_enabled: boolean | null;
  job_name: string | null;
  schedule_cron: string | null;
  missing: string | null;
  route_detail: string | null;
};

/** `approvals.metadata.assignment` — the §8.2 contract a producer sets on a
 * task-fronting card. Every field is optional on read: most live cards predate
 * the contract, and the card falls back to the live resolved route. */
export type CardAssignment = {
  assignee_type?: AssigneeType;
  assignee_id?: string;
  assignee_label?: string;
  project_id?: string;
  route?: DispatchMode;
  route_detail?: string;
  rationale?: string;
};

/** Card/drawer-only fields the tasks API attaches from task_links + work_items_list —
 * not native `tasks` columns, so kept separate from the DB-shaped `Task` above. */
export type TaskWithMeta = Task & {
  pr_url?: string | null;
  session_url?: string | null;
  session_live?: boolean;
  /** The task's project's declared dispatch mode, batched onto the board so an
   * agent-assigned card can show its latency without an RPC per card. */
  dispatch_mode?: DispatchMode | null;
  project_name?: string | null;
  /** Agent runtimes that have a work item on this task, most recent first
   * (board card logo stack). Empty/absent = no agent has worked it yet. */
  workers?: { id: string; name: string; runtime: string | null }[];
};

export type Comment = {
  id: string;
  body: string;
  domain: string;
  author_user_id: string;
  /** T#######: the agent runtime that wrote it (self-declared on a shared token); null = the user. */
  author_runtime_id?: string | null;
  status: "unread" | "acknowledged" | "applied" | "dismissed";
  assignee_runtime_id: string | null;
  owner_user_id: string;
  created_at: string;
  metadata: Record<string, unknown>;
};

/** Related entity/source chip on approvals, comments, timeline. */
export type RelatedChip = {
  type?: string;
  id?: string;
  name?: string;
  label?: string;
  wiki_path?: string;
  /** External URL (e.g. the target X post of an sdr_x_reply) — renders as an outbound link. */
  href?: string;
};

/** One unmet predecessor of an approval (T####### — `approval_dependency_state`). */
export type ApprovalDepRef = {
  kind: "approval" | "task";
  id: string;
  label: string;
  status?: string | null;
  /** `cancelled` = a cancelled task predecessor (flags the card like `rejected`). */
  reason?: "pending" | "rejected" | "cancelled" | "not_done" | "pr_unmerged" | string;
  inherited?: boolean;
};

export type ApprovalDepState = "ready" | "waiting" | "flagged";

export type Approval = {
  id: string;
  item_type: string;
  item_id: string;
  status: string;
  title: string | null;
  summary: string | null;
  metadata: Record<string, unknown> | null;
  on_approve?: Record<string, unknown> | null;
  /** column → human name for FKs on the proposed row (never show a bare uuid). */
  fk_labels?: Record<string, string>;
  item_snapshot?: Record<string, unknown> | null;
  wiki_source_path?: string | null;
  related?: RelatedChip[] | null;
  /** External link for the item under approval (e.g. the target X post) — "Open ↗" button. */
  external_url?: string | null;
  /** Text the operator will paste elsewhere (e.g. the reply draft) — rendered with a copy button. */
  user_copy?: string | null;
  owner_user_id: string | null;
  created_at: string;
  /** Decided rows only (History, T#######). Null on older rows — fall back to updated_at. */
  decided_at?: string | null;
  decision_notes?: string | null;
  updated_at?: string | null;
  /** Denormalised from decisions.answers for queue ranking (D2). */
  confidence?: number | null;
  decision_answer_id?: string | null;
  /** Enrichment: uuid → short_id (e.g. "T#######") for every task referenced
   * by this approval (metadata.task_ids). Display/reference only — never a
   * foreign key. Best-effort; absent when the enrichment lookup failed or
   * the approval references no tasks. */
  task_short_ids?: Record<string, string>;
  /** Enrichment, `task_close_ack` only (T#######): every PR approving this
   * card will merge (task↔PR junction + metadata.pr_url). Absent when the
   * lookup failed — the card then says it MAY merge linked PRs. */
  close_ack_prs?: CloseAckPr[];
  /** T#######: linked PRs closed without merging — the close ignores them. */
  close_ack_skipped_prs?: CloseAckPr[];
  /** Enrichment (T#######): dependency order. Absent/`ready` when the rpc is
   * missing — the queue then behaves exactly as before. */
  dep_state?: ApprovalDepState;
  waiting_on?: ApprovalDepRef[];
  /** Pending cards that list this card as a predecessor. */
  unblocks?: { id: string; title: string }[];
  /** 1..N order number (among waiting cards when dep_state==='waiting'). */
  queue_rank?: number;
  /** "Kicks off" items (T####### item 15) — see lib/kicksOff.ts. */
  kicks_off?: unknown[];
  /** T#######: CoS ranking (approval_rank_set). Null = not yet reviewed. */
  priority_tier?: "do_now" | "today" | "backlog" | "hold" | null;
  priority_rank?: number | null;
  /** One-line reason shown beside the tier chip. */
  rank_reason?: string | null;
  /** The review this rank belongs to. */
  ready_as_of?: string | null;
  /** Runtime name that ranked it. */
  ranked_by?: string | null;
  /** Latest ready_as_of across the pending queue (same on every row). */
  review_as_of?: string | null;
  /** Unranked and created after review_as_of. */
  new_since_review?: boolean;
  /** 0 ranked (latest review), 1 ranked earlier, 2 not yet reviewed, 3 hold. */
  queue_group?: number;
  /** Waiting AND unranked — the only cards the default queue hides. */
  queue_hidden?: boolean;
};

export const BOARD_COLUMNS: TaskStatus[] = [
  "backlog",
  "todo",
  "doing",
  "qa",
  "review",
  "stuck",
  "done",
  "cancelled",
];

/** the operator's auth user id (single-operator cockpit). */
export const OWNER_USER_ID = "00000000-0000-0000-0000-000000000001";
