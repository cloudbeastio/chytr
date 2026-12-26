/**
 * Desk page shell view + section routing (T####### B3, tech §3.2 / product §2).
 * Pure — importable from node tests (relative .ts path).
 */

export const DESK_SECTIONS = [
  "overview",
  "work",
  "capabilities",
  "knowledge",
] as const;

export type DeskSection = (typeof DESK_SECTIONS)[number];

export const ROLE_DESK_VIEWS = [
  "cos",
  "operations",
  "product",
  "sales",
  "marketing",
  "customer_success",
] as const;

export type RoleDeskView = (typeof ROLE_DESK_VIEWS)[number];

export type DeskShellView =
  | RoleDeskView
  | "team"
  | "drone"
  | "root"
  | "shared";

const ROLE_VIEW_MARKERS: ReadonlyArray<{
  view: RoleDeskView;
  keys: readonly string[];
}> = [
  {
    view: "cos",
    keys: [
      "dash",
      "goals",
      "escalations",
      "deck",
      "approvals",
      "tasks",
      "comments",
      "goose-settings",
      "chat",
    ],
  },
  {
    view: "operations",
    keys: [
      "calendar",
      "activities",
      "timeline",
      "knowledge",
      "users",
      "agents",
      "desks",
      "permission-sets",
      "org-structure",
      "domains",
      "integrations",
      "api-keys",
      "organization-settings",
      "approval-types",
      "notifications",
      "work-items",
      "meeting-pipeline",
      "kg-health",
      "queues",
      "logs",
    ],
  },
  {
    view: "product",
    keys: [
      "pull-requests",
      "routines",
      "llms",
      "classifiers",
      "decision-flows",
      "decisions",
      "workflows",
      "workflow-triggers",
    ],
  },
  {
    view: "sales",
    keys: [
      "campaigns",
      "pipeline",
      "deals",
      "products",
      "accounts",
      "contacts",
      "territories",
    ],
  },
  {
    view: "marketing",
    keys: ["marketing-content", "marketing-icp", "assets"],
  },
  {
    view: "customer_success",
    keys: ["cases", "projects"],
  },
];

const LEAD_QUESTIONS: Record<DeskShellView, string> = {
  cos: "Where does work need a decision or a new owner?",
  operations: "What stopped running?",
  product: "What is keeping a change from shipping?",
  sales: "Which deal needs a next step?",
  marketing: "Which campaign deliverable is waiting, and why?",
  customer_success: "Which client promise is at risk?",
  team: "What is this team delivering and who is waiting on them?",
  drone: "When did this agent last run successfully, and what failed?",
  root: "How are child desks performing overall?",
  shared: "What needs attention on this desk?",
};

export function parseDeskSection(raw: string | null | undefined): DeskSection {
  const s = (raw ?? "overview").toLowerCase().trim();
  for (const section of DESK_SECTIONS) {
    if (section === s) return section;
  }
  return "overview";
}

export function resolveDeskShellView(
  projectType: string | null | undefined,
  capabilityKeys: readonly string[],
): DeskShellView {
  const t = (projectType ?? "").toLowerCase();
  if (t === "team") return "team";
  if (t === "drone") return "drone";
  if (t === "root") return "root";
  if (t !== "role") return "shared";

  const keySet = new Set(
    capabilityKeys.map((k) => (typeof k === "string" ? k.toLowerCase() : "")),
  );
  for (const { view, keys } of ROLE_VIEW_MARKERS) {
    if (keys.some((k) => keySet.has(k))) return view;
  }
  return "shared";
}

export function deskViewLeadQuestion(view: DeskShellView): string {
  return LEAD_QUESTIONS[view];
}

export function deskPageHref(
  deskId: string,
  section: DeskSection = "overview",
): string {
  const id = deskId.trim();
  const sec = parseDeskSection(section);
  return `/desks/${id}?section=${sec}`;
}

/** Client engagements use the project drawer, not the role desk page (product §2). */
export function deskPageLinkAllowed(projectType: string | null | undefined): boolean {
  return (projectType ?? "").toLowerCase() !== "client";
}

export function legacyDeskDrawerHref(deskId: string): string {
  return `/desks?open=projects:${deskId.trim()}`;
}