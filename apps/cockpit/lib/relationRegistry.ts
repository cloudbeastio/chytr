/**
 * Relation registry (T#######, design §4.3).
 *
 * One declarative list of the edges between Cockpit records. **Each edge is
 * declared once and both ends read it**, so a back-link is never written
 * twice and the two copies can never drift. `relationsFor(table)` returns the
 * edge list as seen from one host, with the forward/reverse ends already
 * resolved — the reader (`/cockpit/api/related/[table]/[id]`) executes them
 * and `RelatedPanel` renders them.
 *
 * Edge direction convention: an edge is declared in the direction the FK
 * points *away* from, i.e. `from` is the parent / owning side and `to` is the
 * side that carries the reference. Reading it from `from` yields many `to`
 * rows ("Related"); reading it from `to` yields the one `from` row
 * ("Belongs to"). `cardinality` overrides that default per end.
 *
 * Source of truth for the edge set: the relationship map in
 * `(internal design doc)` §3,
 * verified against live cb-main on 2026-12-17. `tests/cockpit-relation-registry.test.mjs`
 * asserts every edge resolves on both ends and that no two edges collide.
 */

/** Fixed group order — §4.2. The eye learns it once, so it never changes per type. */
export const REL_GROUPS = ["work", "people", "commercial", "automation", "history"] as const;
export type RelGroup = (typeof REL_GROUPS)[number];

export const REL_GROUP_LABEL: Record<RelGroup, string> = {
  work: "Work",
  people: "People & orgs",
  commercial: "Commercial",
  automation: "Automation",
  history: "History",
};

/**
 * How the reader gets the rows. Every shape is executable generically, which
 * is what keeps the registry declarative rather than 60 bespoke fetchers.
 *
 * - `fk`    — the `to` table carries `column` pointing at the `from` row.
 * - `join`  — a two-FK link table joins the ends.
 * - `poly`  — a polymorphic link table: `typeColumn`/`idColumn` name the far
 *             end. `typeValues` lists every spelling in the wild (G4 drift).
 * - `jsonb` — the `to` table carries the host's *name* under a jsonb path
 *             (routine → tasks; G1 indexes it).
 * - `rpc`   — an existing SECURITY DEFINER RPC already returns the rows; the
 *             reader filters its result. Used for `ops.*`, which PostgREST
 *             does not expose directly.
 */
export type RelVia =
  | { kind: "fk"; column: string }
  | { kind: "join"; table: string; hostColumn: string; targetColumn: string }
  | {
      kind: "poly";
      table: string;
      /** column on the link table holding the HOST id */
      hostColumn: string;
      /** column naming the far end's type */
      typeColumn: string;
      /** column holding the far end's id */
      idColumn: string;
      /** every spelling of the far type seen in the data (G4 alias drift) */
      typeValues: string[];
    }
  | { kind: "jsonb"; column: string; path: string; hostField: string }
  | { kind: "rpc"; name: string; hostArg?: string; matchField: string };

export type RelEnd = {
  /** Label shown on THIS host for the rows at the other end. */
  label: string;
  group: RelGroup;
  /** `one` renders in "Belongs to"; `many` renders as a Related group. */
  cardinality: "one" | "many";
  /** Hide this end entirely (edge is only meaningful in one direction). */
  hidden?: boolean;
};

export type RelEdge = {
  /** Stable unique key — also the reader's cache key. */
  key: string;
  /** Owning / parent side. */
  from: string;
  /** Referencing side (carries the FK, unless `via` says otherwise). */
  to: string;
  via: RelVia;
  /** How the `from` host sees its `to` rows. */
  forward: RelEnd;
  /** How the `to` host sees its `from` row. */
  back: RelEnd;
  /** Design-doc gap id, when this edge is known-empty or known-degraded. */
  gap?: string;
  note?: string;
};

/** A relation as seen from ONE host, with the ends already resolved. */
export type ResolvedRelation = {
  key: string;
  /** The table at the far end. */
  target: string;
  label: string;
  group: RelGroup;
  cardinality: "one" | "many";
  via: RelVia;
  /** true when the host is the `to` side (we are walking the edge backwards). */
  reverse: boolean;
  gap?: string;
};

const E = (e: RelEdge): RelEdge => e;

/* ------------------------------------------------------------------ *
 * §3.1 Workforce and work
 * ------------------------------------------------------------------ */

const WORKFORCE: RelEdge[] = [
  E({
    key: "runtime.routines.primary",
    from: "agent_runtimes",
    to: "ops_jobs",
    via: { kind: "rpc", name: "ops_routines_list", matchField: "primary_runtime_id" },
    forward: { label: "Routines", group: "automation", cardinality: "many" },
    back: { label: "Primary agent", group: "people", cardinality: "one" },
  }),
  E({
    key: "runtime.routines.alt",
    from: "agent_runtimes",
    to: "ops_jobs",
    via: { kind: "rpc", name: "ops_routines_list", matchField: "alt_runtime_id" },
    forward: { label: "Routines (alternate)", group: "automation", cardinality: "many" },
    back: { label: "Alternate agent", group: "people", cardinality: "one" },
  }),
  E({
    key: "runtime.desks",
    from: "agent_runtimes",
    to: "projects",
    via: { kind: "fk", column: "default_runtime_id" },
    forward: { label: "Desks it defaults for", group: "people", cardinality: "many" },
    back: { label: "Default agent", group: "people", cardinality: "one" },
  }),
  E({
    key: "runtime.tasks.assignee",
    from: "agent_runtimes",
    to: "tasks",
    via: { kind: "fk", column: "assignee_id" },
    forward: { label: "Tasks assigned", group: "work", cardinality: "many" },
    back: { label: "Assignee", group: "people", cardinality: "one" },
    note: "polymorphic: only rows with assignee_type='agent_runtime' (G6)",
  }),
  E({
    key: "runtime.tasks.verifier",
    from: "agent_runtimes",
    to: "tasks",
    via: { kind: "fk", column: "verifier_id" },
    forward: { label: "Tasks to QA", group: "work", cardinality: "many" },
    back: { label: "QA", group: "people", cardinality: "one" },
  }),
  E({
    key: "runtime.tasks.reviewer",
    from: "agent_runtimes",
    to: "tasks",
    via: { kind: "fk", column: "reviewer_id" },
    forward: { label: "Tasks to review", group: "work", cardinality: "many" },
    back: { label: "Reviewer", group: "people", cardinality: "one" },
  }),
  E({
    key: "runtime.work_items",
    from: "agent_runtimes",
    to: "work_items",
    // `work_items_list` exposes `claimed_by`, NOT `runtime_id` (verified
    // against the live function signature 2026-12-18). Since T#######
    // `claimed_by` holds the runtime uuid; older rows carry a free-text agent
    // id and simply do not match, which is the same rule `workItemsForRuntime`
    // already applies on the agent page.
    via: { kind: "rpc", name: "work_items_list", matchField: "claimed_by" },
    forward: { label: "Work items", group: "work", cardinality: "many" },
    back: { label: "Agent", group: "people", cardinality: "one", hidden: true },
  }),
  E({
    key: "runtime.comments",
    from: "agent_runtimes",
    to: "comments",
    via: { kind: "fk", column: "author_runtime_id" },
    forward: { label: "Comments authored", group: "history", cardinality: "many" },
    back: { label: "Author", group: "people", cardinality: "one" },
  }),
  E({
    key: "runtime.approvals",
    from: "agent_runtimes",
    to: "approvals",
    via: { kind: "fk", column: "actor_runtime_id" },
    forward: { label: "Approvals raised", group: "work", cardinality: "many" },
    back: { label: "Raised by", group: "people", cardinality: "one" },
  }),
  E({
    key: "desk.children",
    from: "projects",
    to: "projects",
    via: { kind: "fk", column: "parent_id" },
    forward: { label: "Child desks", group: "people", cardinality: "many" },
    back: { label: "Parent desk", group: "people", cardinality: "one" },
  }),
  E({
    key: "desk.routines",
    from: "projects",
    to: "ops_jobs",
    via: { kind: "rpc", name: "ops_routines_list", matchField: "project_id" },
    forward: { label: "Routines", group: "automation", cardinality: "many" },
    back: { label: "Desk", group: "people", cardinality: "one" },
  }),
  E({
    key: "desk.tasks",
    from: "projects",
    to: "tasks",
    via: { kind: "fk", column: "project_id" },
    forward: { label: "Tasks", group: "work", cardinality: "many" },
    back: { label: "Desk", group: "people", cardinality: "one" },
  }),
  E({
    key: "desk.work_items",
    from: "projects",
    to: "work_items",
    // `work_items_list` returns no project_id, so the desk's work items come
    // from `cockpit_project_detail` — the same RPC the desk page already
    // reads. The BACK end is hidden because those rows carry no desk id to
    // walk home by; a work item reaches its desk through its task, which the
    // panel shows one hop away.
    via: {
      kind: "rpc",
      name: "cockpit_project_detail",
      hostArg: "p_project_id",
      matchField: "project_id",
    },
    forward: { label: "Work items", group: "work", cardinality: "many" },
    back: { label: "Desk", group: "people", cardinality: "one", hidden: true },
  }),
  E({
    key: "desk.charters",
    from: "projects",
    to: "charters",
    via: { kind: "fk", column: "owning_project_id" },
    forward: { label: "Charters", group: "automation", cardinality: "many" },
    back: { label: "Owning desk", group: "people", cardinality: "one" },
  }),
  E({
    key: "desk.skills",
    from: "projects",
    to: "skills",
    via: { kind: "fk", column: "project_id" },
    forward: { label: "Skills", group: "automation", cardinality: "many" },
    back: { label: "Desk", group: "people", cardinality: "one" },
  }),
  E({
    key: "desk.workflows",
    from: "projects",
    to: "workflows",
    via: { kind: "fk", column: "project_id" },
    forward: { label: "Workflows", group: "automation", cardinality: "many" },
    back: { label: "Desk", group: "people", cardinality: "one" },
  }),
  E({
    key: "routine.tasks",
    from: "ops_jobs",
    to: "tasks",
    via: { kind: "jsonb", column: "metadata", path: "routine_name", hostField: "name" },
    forward: { label: "Occurrence tasks", group: "work", cardinality: "many" },
    back: { label: "Routine origin", group: "automation", cardinality: "one" },
    gap: "G1",
  }),
  E({
    key: "routine.skills",
    from: "ops_jobs",
    to: "skills",
    via: { kind: "jsonb", column: "related_job_name", path: "", hostField: "name" },
    forward: { label: "Skills", group: "automation", cardinality: "many" },
    back: { label: "Routine", group: "automation", cardinality: "one" },
  }),
  E({
    key: "task.work_items",
    from: "tasks",
    to: "work_items",
    via: { kind: "rpc", name: "task_work_items", hostArg: "p_task_id", matchField: "task_id" },
    forward: { label: "Work items", group: "work", cardinality: "many" },
    back: { label: "Task", group: "work", cardinality: "one" },
  }),
  E({
    key: "task.prs",
    from: "tasks",
    to: "pull_requests",
    // `task_prs_list` takes p_owner_user_id, NOT a task id (verified against
    // the live signature) — so it is called unfiltered and matched on the
    // `task_id` it returns. Its rows are bindings, not PR records, so the
    // reader resolves them to `github_pull_requests` by (repo, number).
    via: { kind: "rpc", name: "task_prs_list", matchField: "task_id" },
    forward: { label: "Pull requests", group: "work", cardinality: "many" },
    back: { label: "Task", group: "work", cardinality: "one", hidden: true },
    gap: "G2",
  }),
  E({
    key: "task.approvals",
    from: "tasks",
    to: "approvals",
    via: { kind: "join", table: "approval_task_links", hostColumn: "task_id", targetColumn: "approval_id" },
    forward: { label: "Approvals", group: "work", cardinality: "many" },
    back: { label: "Tasks", group: "work", cardinality: "many" },
  }),
  E({
    key: "task.subtasks",
    from: "tasks",
    to: "tasks",
    via: { kind: "fk", column: "parent_task_id" },
    forward: { label: "Subtasks", group: "work", cardinality: "many" },
    back: { label: "Parent task", group: "work", cardinality: "one" },
  }),
  E({
    key: "task.workflow_step",
    from: "workflows",
    to: "tasks",
    via: { kind: "fk", column: "workflow_template_step_id" },
    forward: { label: "Tasks minted", group: "work", cardinality: "many" },
    back: { label: "Workflow origin", group: "automation", cardinality: "one" },
    note: "FK is to workflow_template_steps; the reader resolves step → template",
  }),
  E({
    key: "task.charter_method",
    from: "charters",
    to: "tasks",
    via: { kind: "join", table: "charter_method_tasks", hostColumn: "charter_id", targetColumn: "task_id" },
    forward: { label: "Method tasks", group: "work", cardinality: "many" },
    back: { label: "Charter (method)", group: "automation", cardinality: "one" },
  }),
  E({
    key: "task.charter_obstacle",
    from: "charters",
    to: "tasks",
    via: { kind: "join", table: "charter_obstacle_tasks", hostColumn: "charter_id", targetColumn: "task_id" },
    forward: { label: "Obstacle tasks", group: "work", cardinality: "many" },
    back: { label: "Charter (obstacle)", group: "automation", cardinality: "one" },
  }),
  // NOTE — `work item → child work items` and `work item → PRs` are NOT
  // registered. `ops.work_items` / `ops.work_item_prs` are not exposed through
  // PostgREST, and the one RPC that reads them (`work_items_list`) returns
  // neither `parent_work_item_id` nor any PR column (verified against the live
  // signature, 2026-12-18). Registering them would render a permanently empty
  // group and an "unavailable" line on every work item — worse than an honest
  // absence. A work item reaches its PRs through its task (`task.prs`), one
  // hop away. Closing this properly needs a reader RPC; see the PR body.
  E({
    key: "approval.children",
    from: "approvals",
    to: "approvals",
    via: { kind: "fk", column: "parent_approval_id" },
    forward: { label: "Child approvals", group: "work", cardinality: "many" },
    back: { label: "Parent approval", group: "work", cardinality: "one" },
  }),
  E({
    key: "approval.activity",
    from: "activities",
    to: "approvals",
    via: { kind: "fk", column: "activity_id" },
    forward: { label: "Approvals", group: "work", cardinality: "many" },
    back: { label: "Source activity", group: "history", cardinality: "one" },
  }),
  E({
    key: "approval.skills",
    from: "skills",
    to: "approvals",
    via: { kind: "join", table: "approval_skill_applications", hostColumn: "skill_id", targetColumn: "approval_id" },
    forward: { label: "Approvals applied to", group: "work", cardinality: "many" },
    back: { label: "Skills applied", group: "automation", cardinality: "many" },
  }),
  E({
    key: "comment.targets",
    from: "comments",
    to: "comments",
    via: {
      kind: "poly",
      table: "comment_links",
      hostColumn: "comment_id",
      typeColumn: "related_type",
      idColumn: "related_id",
      typeValues: [],
    },
    forward: { label: "Target record", group: "history", cardinality: "many" },
    back: { label: "Comments", group: "history", cardinality: "many", hidden: true },
    gap: "G4",
    note: "polymorphic both ways — the reader expands typeValues from the alias map",
  }),
  E({
    key: "user.desks",
    from: "users",
    to: "projects",
    via: { kind: "fk", column: "owner_user_id" },
    forward: { label: "Desks owned", group: "people", cardinality: "many" },
    back: { label: "Owner", group: "people", cardinality: "one" },
  }),
  E({
    key: "user.tasks",
    from: "users",
    to: "tasks",
    via: { kind: "fk", column: "owner_user_id" },
    forward: { label: "Tasks owned", group: "work", cardinality: "many" },
    back: { label: "Owner", group: "people", cardinality: "one" },
  }),
];

/* ------------------------------------------------------------------ *
 * §3.2 CRM, marketing, knowledge
 * ------------------------------------------------------------------ */

const CRM: RelEdge[] = [
  E({
    key: "account.contacts",
    from: "accounts",
    to: "contacts",
    via: { kind: "fk", column: "account_id" },
    forward: { label: "Contacts", group: "people", cardinality: "many" },
    back: { label: "Account", group: "people", cardinality: "one" },
  }),
  E({
    key: "account.deals",
    from: "accounts",
    to: "deals",
    via: { kind: "fk", column: "account_id" },
    forward: { label: "Deals", group: "commercial", cardinality: "many" },
    back: { label: "Account", group: "people", cardinality: "one" },
  }),
  E({
    key: "account.deals.end_customer",
    from: "accounts",
    to: "deals",
    via: { kind: "fk", column: "end_customer_account_id" },
    forward: { label: "Deals (as end customer)", group: "commercial", cardinality: "many" },
    back: { label: "End customer", group: "people", cardinality: "one" },
  }),
  E({
    key: "account.deals.bill_to",
    from: "accounts",
    to: "deals",
    via: { kind: "fk", column: "bill_to_account_id" },
    forward: { label: "Deals (as bill-to)", group: "commercial", cardinality: "many" },
    back: { label: "Bill to", group: "people", cardinality: "one" },
  }),
  E({
    key: "account.deals.partner",
    from: "accounts",
    to: "deals",
    via: { kind: "fk", column: "referring_partner_account_id" },
    forward: { label: "Deals (as referring partner)", group: "commercial", cardinality: "many" },
    back: { label: "Referring partner", group: "people", cardinality: "one" },
  }),
  E({
    key: "account.projects",
    from: "accounts",
    to: "projects",
    via: { kind: "fk", column: "account_id" },
    forward: { label: "Projects", group: "commercial", cardinality: "many" },
    back: { label: "Account", group: "people", cardinality: "one" },
  }),
  E({
    key: "account.projects.client",
    from: "accounts",
    to: "projects",
    via: { kind: "fk", column: "client_account_id" },
    forward: { label: "Projects (as client)", group: "commercial", cardinality: "many" },
    back: { label: "Client account", group: "people", cardinality: "one" },
  }),
  E({
    key: "account.icp",
    from: "icp_profiles",
    to: "accounts",
    via: { kind: "fk", column: "icp_id" },
    forward: { label: "Accounts scored", group: "commercial", cardinality: "many" },
    back: { label: "ICP profile", group: "commercial", cardinality: "one" },
  }),
  E({
    key: "account.territories",
    from: "territories",
    to: "accounts",
    via: { kind: "join", table: "account_territories", hostColumn: "territory_id", targetColumn: "account_id" },
    forward: { label: "Accounts", group: "commercial", cardinality: "many" },
    back: { label: "Territories", group: "commercial", cardinality: "many" },
    gap: "G8",
  }),
  E({
    key: "territory.partner",
    from: "accounts",
    to: "territories",
    via: { kind: "fk", column: "partner_account_id" },
    forward: { label: "Territories (as partner)", group: "commercial", cardinality: "many" },
    back: { label: "Partner", group: "people", cardinality: "one" },
  }),
  E({
    key: "territory.children",
    from: "territories",
    to: "territories",
    via: { kind: "fk", column: "parent_id" },
    forward: { label: "Child territories", group: "commercial", cardinality: "many" },
    back: { label: "Parent territory", group: "commercial", cardinality: "one" },
  }),
  E({
    key: "territory.coverage",
    from: "territories",
    to: "contacts",
    via: { kind: "join", table: "territory_coverage", hostColumn: "territory_id", targetColumn: "contact_id" },
    forward: { label: "Coverage", group: "people", cardinality: "many" },
    back: { label: "Territories covered", group: "commercial", cardinality: "many" },
    gap: "G8",
  }),
  E({
    key: "campaign.territories",
    from: "campaigns",
    to: "territories",
    via: { kind: "join", table: "campaign_territories", hostColumn: "campaign_id", targetColumn: "territory_id" },
    forward: { label: "Territories targeted", group: "commercial", cardinality: "many" },
    back: { label: "Campaigns", group: "commercial", cardinality: "many" },
  }),
  E({
    key: "account.cases",
    from: "accounts",
    to: "cases",
    via: { kind: "fk", column: "account_id" },
    forward: { label: "Cases", group: "commercial", cardinality: "many" },
    back: { label: "Account", group: "people", cardinality: "one" },
  }),
  E({
    key: "case.project",
    from: "projects",
    to: "cases",
    via: { kind: "fk", column: "project_id" },
    forward: { label: "Cases", group: "commercial", cardinality: "many" },
    back: { label: "Project", group: "commercial", cardinality: "one" },
  }),
  E({
    key: "account.outcomes",
    from: "accounts",
    to: "engagement_outcomes",
    via: { kind: "fk", column: "account_id" },
    forward: { label: "Outcomes", group: "commercial", cardinality: "many" },
    back: { label: "Account", group: "people", cardinality: "one" },
  }),
  E({
    key: "deal.outcomes",
    from: "deals",
    to: "engagement_outcomes",
    via: { kind: "fk", column: "deal_id" },
    forward: { label: "Outcomes", group: "commercial", cardinality: "many" },
    back: { label: "Deal", group: "commercial", cardinality: "one" },
  }),
  // NOTE — `case → outcomes` is NOT a column on engagement_outcomes. There is
  // no `case_id` there (verified against live cb-main 2026-12-18); the join is
  // the `case_outcomes` table, which the Case drawer already reads directly.
  // Registering a non-existent column would make PostgREST reject the whole
  // select and show the group as an error.
  E({
    key: "project.outcomes",
    from: "projects",
    to: "engagement_outcomes",
    via: { kind: "fk", column: "project_id" },
    forward: { label: "Outcomes", group: "commercial", cardinality: "many" },
    back: { label: "Project", group: "commercial", cardinality: "one" },
  }),
  E({
    key: "campaign.members.account",
    from: "campaigns",
    to: "accounts",
    via: { kind: "join", table: "campaign_members", hostColumn: "campaign_id", targetColumn: "account_id" },
    forward: { label: "Member accounts", group: "commercial", cardinality: "many" },
    back: { label: "Campaigns", group: "commercial", cardinality: "many" },
  }),
  E({
    key: "campaign.members.contact",
    from: "campaigns",
    to: "contacts",
    via: { kind: "join", table: "campaign_members", hostColumn: "campaign_id", targetColumn: "contact_id" },
    forward: { label: "Member contacts", group: "commercial", cardinality: "many" },
    back: { label: "Campaigns", group: "commercial", cardinality: "many" },
  }),
  E({
    key: "contact.manager",
    from: "contacts",
    to: "contacts",
    via: { kind: "join", table: "contact_reports", hostColumn: "manager_contact_id", targetColumn: "contact_id" },
    forward: { label: "Direct reports", group: "people", cardinality: "many" },
    back: { label: "Manager", group: "people", cardinality: "one" },
  }),
  E({
    key: "contact.deals",
    from: "deals",
    to: "contacts",
    via: { kind: "join", table: "deal_contact_roles", hostColumn: "deal_id", targetColumn: "contact_id" },
    forward: { label: "Contacts on this deal", group: "people", cardinality: "many" },
    back: { label: "Deals", group: "commercial", cardinality: "many" },
    gap: "G3",
    note: "0 rows — contact tab stays labelled 'Contacts at this account' until a writer exists",
  }),
  E({
    key: "deal.products",
    from: "products",
    to: "deals",
    via: { kind: "join", table: "deal_line_items", hostColumn: "product_id", targetColumn: "deal_id" },
    forward: { label: "Deals (line items)", group: "commercial", cardinality: "many" },
    back: { label: "Products", group: "commercial", cardinality: "many" },
  }),
  E({
    key: "deal.campaign",
    from: "campaigns",
    to: "deals",
    via: { kind: "fk", column: "campaign_id" },
    forward: { label: "Deals", group: "commercial", cardinality: "many" },
    back: { label: "Campaign", group: "commercial", cardinality: "one" },
  }),
  E({
    key: "deal.icp",
    from: "icp_profiles",
    to: "deals",
    via: { kind: "fk", column: "icp_id" },
    forward: { label: "Deals", group: "commercial", cardinality: "many" },
    back: { label: "ICP profile", group: "commercial", cardinality: "one" },
  }),
  E({
    key: "deal.projects",
    from: "deals",
    to: "projects",
    via: { kind: "fk", column: "deal_id" },
    forward: { label: "Projects", group: "commercial", cardinality: "many" },
    back: { label: "Deal", group: "commercial", cardinality: "one" },
  }),
  E({
    key: "campaign.icps",
    from: "campaigns",
    to: "icp_profiles",
    via: { kind: "join", table: "campaign_icps", hostColumn: "campaign_id", targetColumn: "icp_id" },
    forward: { label: "ICP profiles", group: "commercial", cardinality: "many" },
    back: { label: "Campaigns", group: "commercial", cardinality: "many" },
  }),
  E({
    key: "campaign.products",
    from: "campaigns",
    to: "products",
    via: { kind: "join", table: "campaign_products", hostColumn: "campaign_id", targetColumn: "product_id" },
    forward: { label: "Products", group: "commercial", cardinality: "many" },
    back: { label: "Campaigns", group: "commercial", cardinality: "many" },
  }),
  E({
    key: "campaign.assets",
    from: "campaigns",
    to: "marketing_assets",
    via: { kind: "fk", column: "campaign_id" },
    forward: { label: "Assets", group: "commercial", cardinality: "many" },
    back: { label: "Campaign", group: "commercial", cardinality: "one" },
  }),
  E({
    key: "campaign.content",
    from: "campaigns",
    to: "marketing_content_items",
    via: { kind: "fk", column: "campaign_id" },
    forward: { label: "Content", group: "commercial", cardinality: "many" },
    back: { label: "Campaign", group: "commercial", cardinality: "one" },
  }),
  E({
    key: "asset.project",
    from: "projects",
    to: "marketing_assets",
    via: { kind: "fk", column: "project_id" },
    forward: { label: "Assets", group: "commercial", cardinality: "many" },
    back: { label: "Desk / project", group: "people", cardinality: "one" },
  }),
  E({
    key: "content.parent",
    from: "marketing_content_items",
    to: "marketing_content_items",
    via: { kind: "fk", column: "parent_item_id" },
    forward: { label: "Child items", group: "commercial", cardinality: "many" },
    back: { label: "Parent item", group: "commercial", cardinality: "one" },
  }),
  E({
    key: "content.icp",
    from: "icp_profiles",
    to: "marketing_content_items",
    via: { kind: "jsonb", column: "icp", path: "", hostField: "slug" },
    forward: { label: "Content", group: "commercial", cardinality: "many" },
    back: { label: "ICP profile", group: "commercial", cardinality: "one" },
    gap: "G5",
    note: "text slug, no FK — the reader resolves slug → icp_profiles.slug",
  }),
  E({
    key: "icp.supersedes",
    from: "icp_profiles",
    to: "icp_profiles",
    via: { kind: "fk", column: "supersedes_id" },
    forward: { label: "Superseded by", group: "commercial", cardinality: "many" },
    back: { label: "Supersedes", group: "commercial", cardinality: "one" },
  }),
  E({
    key: "activity.accounts",
    from: "accounts",
    to: "activities",
    via: { kind: "join", table: "activity_account_links", hostColumn: "account_id", targetColumn: "activity_id" },
    forward: { label: "Activities", group: "history", cardinality: "many" },
    back: { label: "Accounts", group: "people", cardinality: "many" },
  }),
  E({
    key: "activity.contacts",
    from: "contacts",
    to: "activities",
    via: { kind: "join", table: "activity_contact_links", hostColumn: "contact_id", targetColumn: "activity_id" },
    forward: { label: "Activities", group: "history", cardinality: "many" },
    back: { label: "Contacts", group: "people", cardinality: "many" },
  }),
  E({
    key: "activity.deals",
    from: "deals",
    to: "activities",
    via: { kind: "join", table: "activity_deal_links", hostColumn: "deal_id", targetColumn: "activity_id" },
    forward: { label: "Activities", group: "history", cardinality: "many" },
    back: { label: "Deals", group: "commercial", cardinality: "many" },
  }),
  E({
    key: "activity.campaigns",
    from: "campaigns",
    to: "activities",
    via: { kind: "join", table: "activity_campaign_links", hostColumn: "campaign_id", targetColumn: "activity_id" },
    forward: { label: "Activities", group: "history", cardinality: "many" },
    back: { label: "Campaigns", group: "commercial", cardinality: "many" },
  }),
  E({
    key: "activity.projects",
    from: "projects",
    to: "activities",
    via: { kind: "join", table: "activity_project_links", hostColumn: "project_id", targetColumn: "activity_id" },
    forward: { label: "Activities", group: "history", cardinality: "many" },
    back: { label: "Projects", group: "commercial", cardinality: "many" },
  }),
  E({
    key: "activity.calendar_event",
    from: "activities",
    to: "activities",
    // A calendar event IS an activities row: `activities.calendar_event_id` is
    // a uuid FK back to `activities(id)` ((internal agent config), T#######).
    // The drawer's `calendar_events` table is keyed by a reconstructed event
    // KEY string, not that uuid, so modelling this edge against the real table
    // is what makes both ends resolve.
    via: { kind: "fk", column: "calendar_event_id" },
    forward: { label: "Meeting notes", group: "history", cardinality: "many" },
    back: { label: "Calendar event", group: "history", cardinality: "one" },
  }),
  E({
    key: "skill.parent",
    from: "skills",
    to: "skills",
    via: { kind: "fk", column: "parent_id" },
    forward: { label: "Child skills", group: "automation", cardinality: "many" },
    back: { label: "Parent skill", group: "automation", cardinality: "one" },
  }),
  E({
    key: "metric.desk",
    from: "projects",
    to: "metric_catalog",
    via: { kind: "fk", column: "owning_project_id" },
    forward: { label: "Metrics", group: "automation", cardinality: "many" },
    back: { label: "Owning desk", group: "people", cardinality: "one" },
  }),
];

/* ------------------------------------------------------------------ *
 * Polymorphic edges — one declaration per far type, so both ends still
 * read a single row of the registry (§4.3).
 * ------------------------------------------------------------------ */

/** `task_links.link_type` → drawer table. Includes every spelling in the wild (G4). */
export const TASK_LINK_ALIASES: Record<string, string[]> = {
  accounts: ["account"],
  contacts: ["contact"],
  deals: ["deal"],
  campaigns: ["campaign"],
  // T#######: a meeting follow-up task links its meeting (activity); the
  // meeting shows its follow-up tasks from the same edge.
  activities: ["activity"],
  marketing_content_items: ["marketing_content", "marketing_content_items"],
  // NOTE — `pr` / `github_pr` are deliberately absent. `task_links.link_id`
  // holds a PR **URL** (2 rows) or free text (1,646 rows: "Y", "Check old work
  // items"), not an id — verified against live cb-main 2026-12-18. Feeding
  // those to an id filter errors the entire group. Task → PRs is served by the
  // `task.prs` edge, which reads real bindings.
  approvals: ["approval"],
  tasks: ["parent_task", "parent", "blocked_by", "recurrence_of", "related", "related_task"],
};

/** `comment_links.related_type` → drawer table (G4 drift: `task` vs `tasks`). */
export const COMMENT_LINK_ALIASES: Record<string, string[]> = {
  tasks: ["task", "tasks"],
  projects: ["project"],
  deals: ["deal"],
  work_items: ["work_item"],
  accounts: ["account"],
  contacts: ["contact"],
  approvals: ["approval"],
  // Same reason as task_links above: the PR id shape in these rows is not a
  // key, so it is not registered.
  campaigns: ["campaign"],
  activities: ["activity"],
};

/** `file_links.entity_type` → drawer table (singular in the data). */
export const FILE_LINK_ALIASES: Record<string, string[]> = {
  tasks: ["task"],
  deals: ["deal"],
  projects: ["project"],
  activities: ["activity"],
  contacts: ["contact"],
  accounts: ["account"],
  campaigns: ["campaign"],
  products: ["product"],
};

/**
 * `goose_thread_links.link_type` → drawer table (T#######, design §7.10). The
 * vocabulary is fixed by `public.goose_link_type()` — singular, one spelling
 * per table, so there is no alias drift to list.
 */
export const GOOSE_THREAD_LINK_ALIASES: Record<string, string[]> = {
  accounts: ["account"],
  contacts: ["contact"],
  deals: ["deal"],
  projects: ["project"],
  campaigns: ["campaign"],
  activities: ["activity"],
  tasks: ["task"],
  approvals: ["approval"],
  files: ["file"],
};

function polyEdges(
  prefix: string,
  hostTable: string,
  table: string,
  hostColumn: string,
  typeColumn: string,
  idColumn: string,
  aliases: Record<string, string[]>,
  forward: Omit<RelEnd, "cardinality">,
  back: Omit<RelEnd, "cardinality">,
  gap?: string,
): RelEdge[] {
  return Object.entries(aliases).map(([target, typeValues]) =>
    E({
      key: `${prefix}.${target}`,
      from: hostTable,
      to: target,
      via: { kind: "poly", table, hostColumn, typeColumn, idColumn, typeValues },
      forward: { ...forward, cardinality: "many" },
      back: { ...back, cardinality: "many" },
      gap,
    }),
  );
}

const POLY: RelEdge[] = [
  ...polyEdges(
    "task_links",
    "tasks",
    "task_links",
    "task_id",
    "link_type",
    "link_id",
    TASK_LINK_ALIASES,
    { label: "Linked records", group: "commercial" },
    { label: "Tasks", group: "work" },
    "G4",
  ),
  ...polyEdges(
    "comment_links",
    "comments",
    "comment_links",
    "comment_id",
    "related_type",
    "related_id",
    COMMENT_LINK_ALIASES,
    { label: "Target record", group: "history" },
    { label: "Comments", group: "history" },
    "G4",
  ),
  ...polyEdges(
    "file_links",
    "files",
    "file_links",
    "file_id",
    "entity_type",
    "entity_id",
    FILE_LINK_ALIASES,
    { label: "Attached to", group: "history" },
    { label: "Files", group: "history" },
  ),
  // Goose threads ↔ the records they are about (T#######, design §7.10).
  // `goose_thread_links` is read under RLS, so a person only ever resolves
  // their own threads. The record-side end is hidden: with New UI off it
  // would add "Goose threads" to every host's Related footer, and with it on
  // the drawer already shows this through GooseRecordItem (flags + recent
  // turns), next to the Related panel. Unhide it once a thread has a drawer.
  ...polyEdges(
    "goose_thread_links",
    "goose_threads",
    "goose_thread_links",
    "thread_id",
    "link_type",
    "link_id",
    GOOSE_THREAD_LINK_ALIASES,
    { label: "Linked records", group: "history" },
    { label: "Goose threads", group: "history", hidden: true },
  ),
];

export const RELATION_EDGES: RelEdge[] = [...WORKFORCE, ...CRM, ...POLY];

/* ------------------------------------------------------------------ *
 * Lookup helpers — the reader and the panel both use these, so neither
 * re-derives the edge set.
 * ------------------------------------------------------------------ */

const BY_KEY = new Map(RELATION_EDGES.map((e) => [e.key, e]));

export function edgeByKey(key: string): RelEdge | undefined {
  return BY_KEY.get(key);
}

/** Every table that appears on either end of at least one edge. */
export function relationTables(): string[] {
  const set = new Set<string>();
  for (const e of RELATION_EDGES) {
    set.add(e.from);
    set.add(e.to);
  }
  return [...set].sort();
}

/**
 * Relations as seen from one host, both directions resolved. Self-edges
 * (`from === to`, e.g. parent task) legitimately yield TWO relations — the
 * children and the parent — which is exactly what both ends rendering means.
 */
export function relationsFor(table: string): ResolvedRelation[] {
  const out: ResolvedRelation[] = [];
  for (const e of RELATION_EDGES) {
    if (e.from === table && !e.forward.hidden) {
      out.push({
        key: e.key,
        target: e.to,
        label: e.forward.label,
        group: e.forward.group,
        cardinality: e.forward.cardinality,
        via: e.via,
        reverse: false,
        gap: e.gap,
      });
    }
    if (e.to === table && !e.back.hidden) {
      out.push({
        key: `${e.key}~back`,
        target: e.from,
        label: e.back.label,
        group: e.back.group,
        cardinality: e.back.cardinality,
        via: e.via,
        reverse: true,
        gap: e.gap,
      });
    }
  }
  return out;
}

/** The "Belongs to" line: the host's one-cardinality relations, in group order. */
export function belongsToFor(table: string): ResolvedRelation[] {
  return relationsFor(table).filter((r) => r.cardinality === "one");
}

/** The grouped "Related" sections, in the fixed §4.2 order. */
export function relatedGroupsFor(
  table: string,
): Array<{ group: RelGroup; label: string; relations: ResolvedRelation[] }> {
  const many = relationsFor(table).filter((r) => r.cardinality === "many");
  return REL_GROUPS.map((group) => ({
    group,
    label: REL_GROUP_LABEL[group],
    relations: many.filter((r) => r.group === group),
  })).filter((g) => g.relations.length > 0);
}
