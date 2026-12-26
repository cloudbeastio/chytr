/** Display grouping for PAT scopes (DB list remains SoT). */

const SCOPE_GROUP_OF: Record<string, string> = {
  contacts: "CRM",
  accounts: "CRM",
  deals: "CRM",
  projects: "CRM",
  products: "CRM",
  activities: "Signals",
  mentions: "Signals",
  rag: "Signals",
  voice: "Signals",
  skills: "Signals",
  campaigns: "Workflow",
  approvals: "Workflow",
  cockpit: "Workflow",
  tasks: "Workflow",
  comments: "Workflow",
  notes: "Workflow",
  marketing: "Marketing",
  work: "Work",
};

const SCOPE_GROUP_ORDER = [
  "CRM",
  "Signals",
  "Workflow",
  "Marketing",
  "Work",
  "Other",
] as const;

export type ScopeGroup = { label: string; scopes: string[] };

/** Defaults checked when issuing a new token (matches Edge auth-pages). */
export const DEFAULT_PAT_SCOPES = [
  "contacts:read",
  "accounts:read",
  "activities:read",
  "mentions:read",
  "rag:read",
] as const;

export function groupPatScopes(scopes: string[]): ScopeGroup[] {
  const byLabel: Record<string, string[]> = {};
  for (const s of scopes) {
    const family = s.split(":")[0] || "";
    const label = SCOPE_GROUP_OF[family] || "Other";
    (byLabel[label] ||= []).push(s);
  }
  return SCOPE_GROUP_ORDER.filter((l) => byLabel[l]?.length).map((l) => ({
    label: l,
    scopes: byLabel[l],
  }));
}

/** Allowed scopes + any legacy scopes still on the token (edit UI). */
export function groupPatScopesForEdit(
  allowed: string[],
  onToken: string[],
): { groups: ScopeGroup[]; legacy: string[] } {
  const allowedSet = new Set(allowed);
  const legacy = onToken.filter((s) => !allowedSet.has(s)).sort();
  const groups = groupPatScopes(allowed);
  if (legacy.length) {
    groups.push({ label: "Legacy (retired — uncheck to drop)", scopes: legacy });
  }
  return { groups, legacy };
}
