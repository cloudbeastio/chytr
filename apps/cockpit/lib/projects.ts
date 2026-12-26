/**
 * Projects surface types (rollout 7c-0a) — the shape of `cockpit_projects_list`
 * and `cockpit_project_detail` (migration 20260807005500_cockpit_projects_surface).
 *
 * Spec: (internal design doc) §8.4.1.
 */

import {
  activeDomainOptionsIn,
  allDomainOptionsIn,
  type DomainRow,
} from "@/lib/domains";
import type { DispatchRoute } from "@/lib/types";
import type { ProjectCullState } from "@/lib/projectCleanup";

/** The enumerated child set — MUST stay in step with `project_child_counts`. */
export type ProjectChildCounts = {
  tasks: number;
  work_items: number;
  notes: number;
  activities: number;
  field_history: number;
  scorecards: number;
};

/**
 * Statuses that mean "this project is over" — hidden from the Projects surface
 * unless the caller opts in with `?include_inactive=1` (the operator, 2026-08-10:
 * *"filter out all cancelled and archived projects on the projects page"*).
 *
 * `cancelled` is the only one that can occur today: `projects_status_check` is
 * `active | paused | stuck | completed | cancelled`, and BOTH the archive
 * action (`ARCHIVE_FIELD`, lib/api/entityWrite.ts) and the D24 soft delete
 * (`project_delete`) write it — for projects, cancelled *is* archived.
 * `archived` is listed anyway so widening the CHECK later cannot silently
 * un-hide rows; it is a cheap guard, not a claim that the value exists.
 *
 * `completed`, `paused`, and `stuck` are deliberately NOT here. A finished
 * project is a record of delivered work; paused/stuck are expected to resume —
 * none of those are what the operator asked to clear away.
 */
export const INACTIVE_PROJECT_STATUSES: ReadonlySet<string> = new Set([
  "cancelled",
  "archived",
]);

/** Compact pulse on list rows (board chips). Detail has the full pulse. */
export type ProjectPulseSummary = {
  live_work_items: number;
  stuck_tasks: number;
  next_tasks: number;
};

export type ProjectPulse = ProjectPulseSummary & {
  last_success_at: string | null;
  route_ok: boolean;
  route_detail: string | null;
};

export type ProjectListItem = {
  id: string;
  name: string | null;
  status: string | null;
  classification: string | null;
  kind: string | null;
  slug: string | null;
  account_id: string | null;
  account_name: string | null;
  client_account_id: string | null;
  client_account_name: string | null;
  deal_id: string | null;
  campaign_id: string | null;
  repo_url: string | null;
  dispatch_mode: string | null;
  default_runtime_id: string | null;
  runtime_name: string | null;
  runtime_enabled: boolean | null;
  owner_user_id: string | null;
  unowned: boolean;
  has_slug: boolean;
  has_sow: boolean;
  /** W1 org spine — null until the operator sets post-deploy. */
  parent_id?: string | null;
  project_type?: string | null;
  /** Human-owned LD|CB|shared wall (W1 ruling 2). Null = derivation fallback. */
  domain?: string | null;
  child_counts: ProjectChildCounts;
  child_total: number;
  /** W3 board pulse chips — absent on pre-migration payloads. */
  pulse?: ProjectPulseSummary | null;
  updated_at: string | null;
  created_at: string | null;
};

export type ProjectListPayload = {
  items: ProjectListItem[];
  total: number;
  returned: number;
  limit: number | null;
  offset: number;
};

export type ProjectHealth = {
  has_slug: boolean;
  has_sow: boolean;
  unowned: boolean;
  child_counts: ProjectChildCounts;
  child_total: number;
  delete_eligible: boolean;
};

export type ProjectRelatedTask = {
  id: string;
  title: string | null;
  status: string | null;
  priority: number | null;
  domain: string | null;
  updated_at: string | null;
  /** Present when API enriches / work_view filters from detail payload. */
  task_type?: string | null;
  short_id?: string | null;
};

export type ProjectScheduleRow = {
  id: string;
  short_id: string | null;
  title: string | null;
  schedule_cron: string | null;
  schedule_enabled: boolean;
  scheduled_action: string | null;
  job_name: string | null;
  last_fired_at: string | null;
};

export type ProjectImmediateTask = {
  id: string;
  short_id: string | null;
  title: string | null;
  status: string | null;
  assignee_type: string | null;
  approver_project_id: string | null;
  approver_project_name: string | null;
};

export type ProjectWorkflowChild = {
  task_id: string;
  short_id: string | null;
  position: number | null;
  status: string | null;
  project_id: string | null;
  project_name: string | null;
  is_external: boolean;
  approver_project_id: string | null;
};

export type ProjectWorkflowActive = {
  id: string;
  short_id: string | null;
  title: string | null;
  status: string | null;
  step_count: number;
  current_position: number | null;
  approver_project_id: string | null;
  approver_project_name: string | null;
  children: ProjectWorkflowChild[];
};

export type ProjectWorkflowTemplate = {
  id: string;
  slug: string | null;
  name: string | null;
  status: string | null;
  enabled: boolean;
  cross_desk_targets: Array<{
    id: string | null;
    slug: string | null;
    name: string | null;
  }>;
};

export type ProjectGoverningSkill = {
  id: string;
  slug: string | null;
  title: string | null;
  kind: string | null;
  domain: string | null;
  status: string | null;
};

export type ProjectHistoryRow = {
  ts: string | null;
  kind: string | null;
  ref: string | null;
  summary: string | null;
};

export type ProjectDispatchedDesk = {
  project_id: string | null;
  project_name: string | null;
  tasks: Array<{
    task_id: string;
    short_id: string | null;
    title: string | null;
    status: string | null;
    position: number | null;
    workflow_task_id: string | null;
    workflow_short_id: string | null;
  }>;
};

/** Work sub-tab filter for GET /projects/:id?work_view= */
export const PROJECT_WORK_VIEWS = ["now", "done", "next"] as const;
export type ProjectWorkView = (typeof PROJECT_WORK_VIEWS)[number];

export type ProjectRelatedDeal = {
  id: string;
  name: string | null;
  stage: string | null;
  status: string | null;
  value: number | null;
  /** `project_deal` = projects.deal_id; `same_account` = a sibling on the account. */
  relation: "project_deal" | "same_account";
  updated_at: string | null;
};

export type ProjectRelatedAccount = {
  id: string;
  name: string | null;
  slug: string | null;
} | null;

export type ProjectRelatedNote = {
  id: string;
  author: string | null;
  section: string | null;
  body: string | null;
  occurred_at: string | null;
  created_at: string | null;
};

export type ProjectRelatedActivity = {
  id: string;
  type: string | null;
  summary: string | null;
  occurred_at: string | null;
  role: string | null;
  link_source: string | null;
};

export type ProjectRelatedWorkItem = {
  id: string;
  kind: string | null;
  status: string | null;
  session_url: string | null;
  branch: string | null;
  created_at: string | null;
  updated_at: string | null;
};

export type ProjectRelated = {
  tasks: ProjectRelatedTask[];
  deals: ProjectRelatedDeal[];
  account: ProjectRelatedAccount;
  client_account: ProjectRelatedAccount;
  notes: ProjectRelatedNote[];
  activities: ProjectRelatedActivity[];
  work_items: ProjectRelatedWorkItem[];
};

/**
 * A job on an agent linked to a project — from `ops_job_runtime_binds`.
 * `trigger_mode` is the job-level vocabulary (`instant` | `scheduled`);
 * project `dispatch_mode` is the separate intent that picks among work-channel
 * jobs on the default runtime.
 */
export type ProjectTrigger = {
  name: string;
  enabled: boolean;
  trigger_mode: string | null;
  schedule_cron: string | null;
  /** True when this job is the one `project_dispatch_route` would fire now. */
  satisfies_route: boolean;
  /**
   * How this job relates to the project:
   *   - `project` — `job_definitions.project_id` points at this project
   *   - `runtime` — job runs on the project's default runtime (work channel)
   */
  link: "project" | "runtime";
};

/**
 * An agent runtime shown on the project drawer Agents tab.
 *
 * Two link axes, both surfaced:
 *   1. **default** — `projects.default_runtime_id` (1:1 work channel)
 *   2. **job** — `ops.job_definitions.project_id` → `primary_runtime_id`
 *
 * An agent can be both (default AND have project-owned jobs).
 */
export type ProjectLinkedAgent = {
  id: string;
  name: string | null;
  /** `ops.agent_runtimes.runtime` — cursor_automation / claude_ccr / grok_bot / … */
  kind: string | null;
  enabled: boolean;
  is_default: boolean;
  /** Jobs that link this agent to the project and/or its work-channel triggers. */
  jobs: ProjectTrigger[];
};

/** @deprecated Prefer `ProjectLinkedAgent` — kept as the default-agent alias. */
export type ProjectAgent = Omit<ProjectLinkedAgent, "is_default" | "jobs">;

/** Human labels for `ops.agent_runtimes.runtime` — keep in step with AgentsSettings. */
export const AGENT_RUNTIME_KIND_LABELS: Record<string, string> = {
  cursor_automation: "Cursor Automation",
  claude_ccr: "Claude CCR",
  claude_ccma: "Claude CCMA",
  cursor_cloud: "Cursor Cloud",
  grok_bot: "Grok Bots",
};

export type ProjectDetail = {
  ok: boolean;
  error?: string;
  project: Record<string, unknown> & {
    id: string;
    name: string | null;
    unowned?: boolean;
  };
  related: ProjectRelated;
  binding: DispatchRoute | null;
  health: ProjectHealth;
  /** W3 §G.1 pulse — drawer header chips. */
  pulse?: ProjectPulse | null;
  schedules?: ProjectScheduleRow[];
  immediate_tasks?: ProjectImmediateTask[];
  workflows?: {
    templates: ProjectWorkflowTemplate[];
    active: ProjectWorkflowActive[];
  };
  governing_skills?: ProjectGoverningSkill[];
  history?: ProjectHistoryRow[];
  dispatched_work?: ProjectDispatchedDesk[];
  /**
   * Server-side Now/Done/Next filter result when `?work_view=` is set.
   * Scheduled templates are never included (F3).
   */
  work_view?: ProjectWorkView | null;
  work_tasks?: ProjectRelatedTask[];
  /**
   * The open `project_delete_log` row when this project has been soft-deleted
   * (7c-0c). Null for a live project — and null is NOT the same as
   * `status === 'cancelled'`: a project cancelled for real carries no log row,
   * and `project_delete_undo` deliberately refuses to "restore" it.
   *
   * Added by the API route, not by `cockpit_project_detail` — see the comment
   * there.
   */
  cull?: ProjectCullState;
  /**
   * Agents linked to this project (default runtime + job_definitions.project_id)
   * plus per-agent job/trigger inventory. Added by the API route (same
   * enrichment pattern as `cull` / `campaign_name`).
   */
  agents?: ProjectLinkedAgent[];
  /** Convenience: the default work-channel agent, or null if unbound. */
  agent?: ProjectAgent | null;
  /** Convenience: jobs on the default agent's runtime (work-channel triggers). */
  triggers?: ProjectTrigger[];
};

/**
 * The ONLY project columns this surface may write, and the server-side
 * allow-list the PATCH route enforces (spec item 5).
 *
 * `account_id`, `default_runtime_id` and `dispatch_mode` were added 2026-08-07
 * at the operator's explicit request (*"in the edit project it needs a dropdown for
 * account — or predictive search"*, *"edit page also doesn't have a runtime
 * binding dropdown list"*). The first two get pickers rather than uuid boxes;
 * the binding pair is edited together, because it carries a two-sided invariant
 * (D17) that `trg_projects_dispatch_mode_validate` enforces at the database —
 * declaring a mode with no runtime, a runtime that is disabled, or a
 * runtime/mode pair with no enabled job all raise there, verbatim, whatever
 * this route allows.
 *
 * `end_customer_account_id`, `bill_to_account_id`, `deal_id` and `campaign_id`
 * were added 2026-08-09 (task dce44e94 — the operator: *"I really need the project field
 * updates so I can close out and merge projects correctly"*):
 *   - The two PARTY columns (party-roles Phase 1b, 20260809174600) had no editor
 *     anywhere in Cockpit, so the three-party engagements the model exists for —
 *     Acme contracts us / Umbrella corp receive the work, Vandelay
 *     contracts us / Cyberdyne health receive it — could not be recorded at all.
 *   - `deal_id` / `campaign_id` were previously withheld as "owned by the
 *     conversion and link paths". That reasoning held while the only way to set
 *     them was a conversion; it does not survive close-out, where the project
 *     being closed is routinely the one whose deal link was never written. The
 *     conversion path still owns MINTING a deal from a project; this only lets
 *     an existing one be linked. Both are FK-validated below.
 *
 * Everything still omitted is omitted deliberately:
 *   - `slug` — the wiki↔cb-main sync join key (also DB-guarded by
 *     `trg_projects_forbid_slug_change` and `apply_field_write`'s protected list).
 *   - `id`, `owner_user_id`, `kind`, `sow_version_id` — identity/automation state.
 *     `owner_user_id` is reassigned only via admin `project_set_owner`
 *     (POST /cockpit/api/projects/:id/owner) — W1 R1 / DoD-W1-API-011.
 *
 * W1 org spine (2026-08-13): `parent_id`, `project_type`, `domain` are editable
 * here so the operator can parent desks and tag the wall post-deploy (ruling 5 / ruling 2).
 */
export const PROJECT_EDITABLE_FIELDS = [
  "name",
  "status",
  "classification",
  "parent_id",
  "project_type",
  "domain",
  "account_id",
  "client_account_id",
  "end_customer_account_id",
  "bill_to_account_id",
  "deal_id",
  "campaign_id",
  "default_runtime_id",
  "dispatch_mode",
  "start_date",
  "end_date",
  "repo_url",
] as const;

/** Org-tree axis — mirrors `projects_project_type_check`. */
export const PROJECT_TYPE_VALUES = [
  "root",
  "role",
  "team",
  "client",
  "drone",
] as const;

export type ProjectType = (typeof PROJECT_TYPE_VALUES)[number];

export const PROJECT_TYPE_LABELS: Record<ProjectType, string> = {
  root: "Root",
  role: "Role",
  team: "Team",
  client: "Client",
  drone: "Drone",
};

export const PROJECT_TYPE_FILTER_OPTIONS = [
  "all",
  ...PROJECT_TYPE_VALUES,
] as const;

export type ProjectTypeFilterValue =
  (typeof PROJECT_TYPE_FILTER_OPTIONS)[number];

/**
 * Project domains are DATA now (public.domains catalog). Callers pass the
 * catalog; archived values remain valid (filters include them, pickers only
 * offer active ∪ {current}).
 */
export type ProjectDomain = string;

export function projectDomainValues(catalog: readonly DomainRow[]): string[] {
  return allDomainOptionsIn(catalog);
}

export function projectDomainWriteOptions(
  catalog: readonly DomainRow[],
  current?: string | null,
): string[] {
  return activeDomainOptionsIn(catalog, current);
}

/**
 * The party columns, in the order the drawer shows them. NULL on either means
 * "same as sold-to" (`account_id`) — it is a POSITIVE assertion, never
 * "unknown", which is why clearing one is a real edit and not a tidy-up.
 * See `(internal agent config)` and migration 20260809174600 §2.
 */
export const PROJECT_PARTY_FIELDS = [
  "end_customer_account_id",
  "bill_to_account_id",
] as const;

/**
 * The columns `execute_entity_merge`'s `c_project_backfill` copies from the
 * loser onto the winner when the winner's own value is blank — mirrored here
 * (migration 20260809223000) so the merge card can tell the operator exactly which facts
 * a merge would carry over, instead of listing four of them and silently
 * dropping the rest.
 *
 * MIRROR, not source of truth: the array in the SQL function is authoritative.
 * `tests/sql/project-close-out-assertions.sql` C1 asserts the SQL side and
 * `tests/project-close-out.test.mjs` asserts this list matches it, so the two
 * cannot drift apart unnoticed.
 */
export const PROJECT_MERGE_BACKFILL_FIELDS = [
  "account_id",
  "client_account_id",
  "deal_id",
  "campaign_id",
  "classification",
  "start_date",
  "end_date",
  "repo_url",
  "end_customer_account_id",
  "bill_to_account_id",
] as const;

/**
 * The two terminal statuses a close-out can land on, and what each asserts.
 * `(internal agent config)` documents the wiki vocabulary as
 * `planning | active | paused | stuck | complete | cancelled`; the cb-main
 * CHECK is `PROJECT_STATUS_VALUES` (`complete` → `completed`). These are that
 * enum's closing half — the pair a project can be closed OUT to, as opposed to
 * `active`/`paused`/`stuck`, which are still-running states.
 *
 * `cancelled` is deliberately NOT a synonym for "we finished": it is also the
 * value `project_delete` writes for a soft-deleted row, so a genuine
 * cancellation and a cull look identical on the column alone. The difference is
 * the `project_delete_log` row — which is why the close-out panel refuses to
 * touch a project that is currently soft-deleted and points at Undo instead.
 */
export const PROJECT_CLOSE_OUT_STATUSES = [
  {
    value: "completed",
    label: "Completed — the work was delivered",
  },
  {
    value: "cancelled",
    label: "Cancelled — the work stopped and will not be delivered",
  },
] as const;

export type ProjectCloseOutStatus =
  (typeof PROJECT_CLOSE_OUT_STATUSES)[number]["value"];

/** `projects_dispatch_mode_chk`. Null = undeclared, which is always legal. */
export const PROJECT_DISPATCH_MODES = ["instant", "drain"] as const;

/** One row of `/cockpit/api/runtimes/binding-options`. */
export type RuntimeBindingOption = {
  id: string;
  name: string | null;
  enabled: boolean;
  instant_job: string | null;
  drain_job: string | null;
  drain_cron: string | null;
  /** Modes this runtime can actually satisfy right now — [] when disabled. */
  satisfiable: string[];
};

export type ProjectEditableField = (typeof PROJECT_EDITABLE_FIELDS)[number];

/** Mirrors the `projects_status_check` CHECK constraint. */
export const PROJECT_STATUS_VALUES = [
  "active",
  "paused",
  "stuck",
  "completed",
  "cancelled",
] as const;

export type ProjectStatus = (typeof PROJECT_STATUS_VALUES)[number];

/** Chip-bar filter options — "all" plus every CHECK value, board column order. */
export const PROJECT_STATUS_FILTER_OPTIONS = [
  "all",
  ...PROJECT_STATUS_VALUES,
] as const;

export type ProjectStatusFilterValue =
  (typeof PROJECT_STATUS_FILTER_OPTIONS)[number];

/** Display labels for status chips / table filters. */
export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  active: "Active",
  paused: "Paused",
  stuck: "Stuck",
  completed: "Completed",
  cancelled: "Cancelled",
};

/** Mirrors the `projects_classification_check` CHECK constraint. */
export const PROJECT_CLASSIFICATION_VALUES = [
  "internal",
  "client",
  "partner",
] as const;

/**
 * Now/Done/Next task filter (F3: never include task_type='scheduled').
 * Workflow parents stay out of these lists — they live under Workflows.
 */
export function filterProjectWorkTasks(
  tasks: ProjectRelatedTask[],
  view: ProjectWorkView,
): ProjectRelatedTask[] {
  return tasks.filter((t) => {
    if (t.task_type === "scheduled" || t.task_type === "workflow") return false;
    const status = (t.status || "").toLowerCase();
    switch (view) {
      case "now":
        return status === "doing" || status === "stuck" || status === "qa" || status === "review";
      case "done":
        return status === "done" || status === "cancelled";
      case "next":
        return status === "backlog" || status === "todo";
      default: {
        const _exhaustive: never = view;
        return _exhaustive;
      }
    }
  });
}
