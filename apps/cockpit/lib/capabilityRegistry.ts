/**
 * Capability registry v1 — the versioned catalog of every existing Cockpit
 * destination (Goose slice 1, T#######; spec: (internal design doc)
 * 2026-12-16_goose-open-questions-and-slice-1.md §2.1).
 *
 * This is a catalog of ROUTES, not a copy of business data. Each entry names
 * a stable key, its display label, search aliases, the directory section it
 * belongs to (the plan's §3 regrouping), the existing route it links to, and
 * an `adminOnly` hint that mirrors today's nav enforcement (the Admin group
 * is hidden for non-admin members — T#######). The hint only HIDES entries
 * from the directory and search for members; it never grants anything — every
 * route keeps enforcing its own guards and RLS when visited directly.
 *
 * v1 is pages only: no `actions` field exists yet, so unknown operations are
 * unavailable by construction (plan §3, "Default unknown operations to
 * unavailable"). Coverage = the full AppShell NAV (9 groups, 40 entries;
 * tests/goose-slice1-four-destinations.test.mjs reconciles the two) plus the
 * direct workspace routes the plan names. `/docs` is deliberately absent:
 * docs have no index route (only /docs/cockpit/[section]/[slug] deep links),
 * and the registry never links a route that cannot render.
 */

export const REGISTRY_VERSION = "1";

export type DirectorySection =
  | "Strategy"
  | "Departments · Sales"
  | "Departments · Marketing"
  | "Departments · Operations & Product"
  | "Departments · Support"
  | "Workforce"
  | "Knowledge"
  | "Automations"
  | "Administration"
  | "Workspace";

export const DIRECTORY_SECTIONS: DirectorySection[] = [
  "Strategy",
  "Departments · Sales",
  "Departments · Marketing",
  "Departments · Operations & Product",
  "Departments · Support",
  "Workforce",
  "Knowledge",
  "Automations",
  "Administration",
  "Workspace",
];

export type CapabilityEntry = {
  /** Stable key — never reused, never renamed casually. */
  key: string;
  /** Display label; matches today's nav label where the entry came from it. */
  label: string;
  /** Lowercase search aliases (the label itself always matches too). */
  aliases: string[];
  section: DirectorySection;
  /** Existing app route. The registry never mints a second route for a page. */
  route: string;
  /**
   * Mirrors today's Admin-group hiding (T#######): true = hidden from the
   * directory and page search for non-admin members. A hint, not a grant.
   */
  adminOnly?: boolean;
};

export const CAPABILITY_REGISTRY: CapabilityEntry[] = [
  // ── Strategy ────────────────────────────────────────────────────────────
  { key: "dash", label: "Dash", aliases: ["dashboard", "home", "overview"], section: "Strategy", route: "/dash" },
  { key: "goals", label: "Goals", aliases: ["charters", "metrics", "outcomes", "okrs"], section: "Strategy", route: "/goals" },

  // ── Departments · Sales ─────────────────────────────────────────────────
  { key: "campaigns", label: "Campaigns", aliases: ["sales motions", "plays"], section: "Departments · Sales", route: "/campaigns" },
  { key: "pipeline", label: "Pipeline", aliases: ["funnel", "forecast"], section: "Departments · Sales", route: "/pipeline" },
  { key: "deals", label: "Deals", aliases: ["opportunities", "sales"], section: "Departments · Sales", route: "/sales" },
  { key: "products", label: "Products", aliases: ["catalog", "skus"], section: "Departments · Sales", route: "/products" },

  // ── Departments · Marketing ─────────────────────────────────────────────
  { key: "marketing-content", label: "Content", aliases: ["marketing content", "posts", "blog"], section: "Departments · Marketing", route: "/marketing-content" },
  { key: "marketing-icp", label: "ICP", aliases: ["ideal customer profile", "icp profiles"], section: "Departments · Marketing", route: "/marketing-icp" },
  { key: "assets", label: "Assets", aliases: ["marketing assets", "media"], section: "Departments · Marketing", route: "/assets" },

  // ── Departments · Operations & Product ──────────────────────────────────
  { key: "calendar", label: "Calendar", aliases: ["events", "meetings", "schedule"], section: "Departments · Operations & Product", route: "/calendar" },
  { key: "approvals", label: "Approvals", aliases: ["inbox", "cards", "decisions queue", "review queue"], section: "Departments · Operations & Product", route: "/approvals" },
  { key: "escalations", label: "Escalations", aliases: ["cos", "escalation queue", "chief of staff"], section: "Departments · Operations & Product", route: "/escalations", adminOnly: true },
  { key: "tasks", label: "Tasks", aliases: ["todo", "board", "work"], section: "Departments · Operations & Product", route: "/tasks" },
  { key: "work-items", label: "Work Items", aliases: ["work items", "tickets", "claims"], section: "Departments · Operations & Product", route: "/work-items" },
  { key: "pull-requests", label: "PRs", aliases: ["pull requests", "prs", "merges"], section: "Departments · Operations & Product", route: "/pull-requests" },

  // ── Departments · Support ───────────────────────────────────────────────
  { key: "cases", label: "Cases", aliases: ["support", "tickets"], section: "Departments · Support", route: "/cases" },

  // ── Workforce ───────────────────────────────────────────────────────────
  { key: "users", label: "Users", aliases: ["people", "members", "humans"], section: "Workforce", route: "/settings/users", adminOnly: true },
  { key: "agents", label: "Agents", aliases: ["runtimes", "agent runtimes", "fleet"], section: "Workforce", route: "/settings/agents" },
  { key: "desks", label: "Desks", aliases: ["projects desks", "teams"], section: "Workforce", route: "/desks" },
  { key: "permission-sets", label: "Perm Sets", aliases: ["permission sets", "perm sets", "roles", "profiles"], section: "Workforce", route: "/settings/permission-sets", adminOnly: true },

  // ── Knowledge ───────────────────────────────────────────────────────────
  { key: "accounts", label: "Accounts", aliases: ["companies", "organizations"], section: "Knowledge", route: "/accounts" },
  { key: "contacts", label: "Contacts", aliases: ["people", "persons"], section: "Knowledge", route: "/contacts" },
  { key: "activities", label: "Activities", aliases: ["meetings", "notes", "timeline events"], section: "Knowledge", route: "/activities" },
  { key: "territories", label: "Territories", aliases: ["patches", "coverage"], section: "Knowledge", route: "/territories" },
  { key: "knowledge", label: "Knowledge", aliases: ["skills", "sops", "families"], section: "Knowledge", route: "/settings/knowledge" },

  // ── Automations ─────────────────────────────────────────────────────────
  { key: "routines", label: "Routines", aliases: ["schedules", "cron", "heartbeat"], section: "Automations", route: "/settings/routines" },
  { key: "llms", label: "LLMs", aliases: ["models", "providers", "bindings"], section: "Automations", route: "/settings/llms" },
  { key: "classifiers", label: "Classifiers", aliases: ["classification", "question sets"], section: "Automations", route: "/settings/classifiers" },
  { key: "decision-flows", label: "Decision Flows", aliases: ["decision flows", "judgments", "gates"], section: "Automations", route: "/settings/decision-flows" },
  { key: "decisions", label: "Decisions", aliases: ["verdicts", "decision runs"], section: "Automations", route: "/decisions" },
  { key: "workflows", label: "Workflows", aliases: ["workflow templates", "pipelines"], section: "Automations", route: "/settings/workflows" },
  { key: "workflow-triggers", label: "Workflow Triggers", aliases: ["workflow triggers", "triggers"], section: "Automations", route: "/settings/workflow-triggers" },

  // ── Administration (adminOnly mirrors today's Admin nav group) ──────────
  { key: "integrations", label: "Integrations", aliases: ["connections", "oauth", "services"], section: "Administration", route: "/settings/integrations", adminOnly: true },
  { key: "api-keys", label: "API Keys", aliases: ["api keys", "tokens", "pats"], section: "Administration", route: "/settings/keys", adminOnly: true },
  { key: "organization-settings", label: "Organization settings", aliases: ["company", "logo", "address", "org profile"], section: "Administration", route: "/settings/organization", adminOnly: true },
  // Goose chat anywhere (T#######): personal Goose settings for everyone; the org section inside the page is admin-only.
  { key: "goose-settings", label: "Goose", aliases: ["goose settings", "chat settings", "assistant", "goose memory", "voice"], section: "Administration", route: "/settings/goose" },
  { key: "domains", label: "Domains", aliases: ["ld cb wall", "domain wall"], section: "Administration", route: "/settings/domains", adminOnly: true },
  { key: "email-rules", label: "Email rules", aliases: ["email rules", "sender rules", "inbox sorting", "email triage", "email test mode"], section: "Administration", route: "/settings/email-rules", adminOnly: true },
  { key: "approval-types", label: "Approval types", aliases: ["approval types", "approval classes", "human-only classes"], section: "Administration", route: "/settings/approvals", adminOnly: true },
  { key: "kg-health", label: "KG Health", aliases: ["kg health", "knowledge graph", "health"], section: "Administration", route: "/health", adminOnly: true },
  { key: "meeting-pipeline", label: "Meeting Pipeline", aliases: ["meeting pipeline", "ingestion", "ingest health"], section: "Administration", route: "/meeting-pipeline", adminOnly: true },
  { key: "notifications", label: "Notifications", aliases: ["alerts", "callouts"], section: "Administration", route: "/notifications", adminOnly: true },
  { key: "queues", label: "Queues", aliases: ["jobs", "pgmq", "workers"], section: "Administration", route: "/queue" },
  { key: "logs", label: "Logs", aliases: ["audit", "mcp audit", "chytr logs"], section: "Administration", route: "/logs" },

  // ── Workspace (direct routes the plan names; not in the nav groups) ─────
  { key: "org-structure", label: "Org Structure", aliases: ["org structure", "org chart", "reporting lines"], section: "Workspace", route: "/org-structure" },
  { key: "projects", label: "Projects", aliases: ["client projects", "engagements"], section: "Workspace", route: "/projects" },
  { key: "timeline", label: "Timeline", aliases: ["history", "feed"], section: "Workspace", route: "/timeline" },
  { key: "comments", label: "Comments", aliases: ["discussion", "threads"], section: "Workspace", route: "/comments" },
  { key: "chat", label: "Chat", aliases: ["graph chat", "ask"], section: "Workspace", route: "/chat" },
  { key: "deck", label: "Deck", aliases: ["swipe deck", "approval deck", "cards"], section: "Workspace", route: "/deck" },
];

/** Entries visible to this viewer (adminOnly hides for members; hint only). */
export function visibleEntries(isAdmin: boolean): CapabilityEntry[] {
  return isAdmin
    ? CAPABILITY_REGISTRY
    : CAPABILITY_REGISTRY.filter((e) => !e.adminOnly);
}

/** Case-insensitive label/alias match for directory filtering and search. */
export function matchEntries(
  query: string,
  isAdmin: boolean,
): CapabilityEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return visibleEntries(isAdmin).filter(
    (e) =>
      e.label.toLowerCase().includes(q) ||
      e.key.includes(q) ||
      e.aliases.some((a) => a.includes(q)),
  );
}

/**
 * The four-destination rail (slice 1): aliases onto existing routes. Home
 * points at the Goose Home view (T#######, /home) — that page itself
 * redirects to /dash when the flag is off, and the rail only renders this
 * list when the flag is on, so flag-off behaviour is unchanged.
 */
export const FOUR_DESTINATIONS = [
  { key: "home", label: "Home", route: "/home" },
  { key: "inbox", label: "Inbox", route: "/approvals" },
  { key: "work", label: "Work", route: "/tasks" },
  { key: "organization", label: "Organization", route: "/org" },
] as const;

/**
 * app_settings key for the reversible switch. Absent, unreadable, or anything
 * but the string "true" ⇒ OFF (today's nav, byte-identical). app_settings is
 * owner/admin-readable under current RLS, so in v1 members always see the
 * legacy nav even when the flag is on — a known, documented slice-1 limit
 * (no-migration constraint); the flag surface widens in a later slice.
 */
export const FOUR_DESTINATIONS_FLAG = "feature.cockpit_four_destinations";

/**
 * Per-user "New UI" toggle (account menu, bottom left). Stored in the signed-in
 * user's Supabase auth user_metadata under this key — a UI preference only,
 * never an authorization input (user_metadata is user-writable).
 */
export const NEW_UI_USER_PREF_KEY = "cockpit_new_ui";

/**
 * Resolve whether the four-destination rail shows for this user.
 * The user's own choice wins when they have made one (true or false); with no
 * choice yet, the global app_settings flag is the default. So the global flag
 * sets who starts on the new UI, and each user can opt in or out from there.
 */
export function resolveNewUi(userPref: unknown, globalFlag: boolean): boolean {
  if (userPref === true || userPref === "true") return true;
  if (userPref === false || userPref === "false") return false;
  return globalFlag;
}
