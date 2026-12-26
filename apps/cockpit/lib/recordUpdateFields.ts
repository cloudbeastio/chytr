/**
 * Editable sync-inverse field metadata per entity table (plan §4).
 * Hardcoded for Next UI — mirrors scripts/lib/entity-md-field-map.mjs on patcher branch.
 */

import type { EntityTable } from "@/lib/cbmainOps";
import type { EntitySelectTable } from "@/components/EntitySelect";

export type FieldKind =
  | "text"
  | "textarea"
  | "number"
  | "date"
  | "select"
  | "fk_slug"
  | "checkbox"
  | "json";

export type RecordFieldDef = {
  /** Key sent to Edge `record-update` `fields` object */
  key: string;
  label: string;
  kind: FieldKind;
  /** Read initial display value from this DB column when different from `key` */
  dbKey?: string;
  /**
   * For `fk_slug` fields: which entity table this reference points at, so the
   * form can mount the shared `EntitySelect` against the right search route
   * instead of rendering a free-text box (2026-08-10, task 234e3c5f). Mirrors
   * `FK_TARGET_TABLE` in lib/api/entityWrite.ts — that map is the server-side
   * resolver and cannot be imported into a client component, so this is the
   * client-side half. A field without it falls back to a text input, which is
   * the pre-existing behaviour rather than a broken one.
   */
  fkTable?: EntitySelectTable;
  options?: { value: string; label: string }[];
  placeholder?: string;
  help?: string;
};

// Exported (not just module-local) so lib/entityDbFields.ts — the parallel
// DB-direct (Cockpit CRUD) field registry — can reuse the same vocab instead
// of drifting a second copy. Purely additive; no behavior change here.
export const DEAL_STAGES = [
  "Lead",
  "Qualification",
  "Discovery",
  "Value Proposition",
  "Proposal",
  "Negotiate",
  "Contract",
  "Closed Won",
  "Closed Lost",
] as const;

export const PROJECT_STATUSES = [
  "active",
  "paused",
  "stuck",
  "completed",
  "cancelled",
] as const;

export const CAMPAIGN_STATUSES = [
  "draft",
  "active",
  "paused",
  "completed",
  "archived",
] as const;

/** cb-main `campaigns.campaign_type` CHECK — NOT NULL. */
export const CAMPAIGN_TYPES = [
  "outbound_marketing",
  "internal_initiative",
] as const;

/** cb-main `deals.status` CHECK ((earlier migration)) — distinct
 * from the wiki-facing pipeline `stage` above; DB-direct forms expose both. */
export const DEAL_STATUSES = ["open", "won", "lost", "stalled"] as const;

/** cb-main `deals.lead_source` CHECK ((earlier migration),
 * T#######; `claude` added by (earlier migration),
 * T#######) — the channel that produced the deal. Nullable. */
export const DEAL_LEAD_SOURCES = [
  "outbound-email",
  "x",
  "referral-client",
  "warm-intro",
  "owner-network",
  "inbound-site",
  "partner",
  "claude",
] as const;

/** Display labels for `deals.lead_source`. A value with no entry renders as
 * the raw value. `claude` = an AI-assistant referral (the operator, 2026-12-10, T#######:
 * Claude recommended Chytr to the 3PA buyer in a chat). */
export const DEAL_LEAD_SOURCE_LABELS: Record<string, string> = {
  claude: "Claude (AI referral)",
};

export function dealLeadSourceLabel(v: string | null | undefined): string {
  if (!v) return "";
  return DEAL_LEAD_SOURCE_LABELS[v] ?? v;
}

/** cb-main `contacts.relationship` / `accounts.relationship` CHECK
 * ((earlier migration), T#######). Anything
 * but `cold` is excluded from every outreach / list pull. */
export const RELATIONSHIPS = ["cold", "warm", "partner", "customer", "personal"] as const;

export const RELATIONSHIP_LABELS: Record<string, string> = {
  cold: "Cold (outreach OK)",
  warm: "Warm — no cold outreach",
  partner: "Partner — no cold outreach",
  customer: "Customer — no cold outreach",
  personal: "Personal — no cold outreach",
};

export function relationshipLabel(v: string | null | undefined): string {
  if (!v) return "";
  return RELATIONSHIP_LABELS[v] ?? v;
}

const CONTACT_FIELDS: RecordFieldDef[] = [
  { key: "full_name", label: "Full name", kind: "text" },
  { key: "first_name", label: "First name", kind: "text" },
  { key: "last_name", label: "Last name", kind: "text" },
  { key: "email", label: "Email", kind: "text" },
  { key: "title", label: "Title", kind: "text" },
  { key: "location", label: "Location", kind: "text" },
  { key: "linkedin_url", label: "LinkedIn URL", kind: "text" },
  { key: "summary", label: "Summary", kind: "textarea" },
  {
    key: "account_slug",
    label: "Account (wiki slug)",
    kind: "fk_slug",
    dbKey: "account_id",
    placeholder: "e.g. acme-corp",
    help: "Wiki-linked account slug — updates Related Entities both halves.",
  },
];

const ACCOUNT_FIELDS: RecordFieldDef[] = [
  { key: "summary", label: "Summary", kind: "textarea" },
  { key: "industry", label: "Industry", kind: "text" },
  { key: "website", label: "Website", kind: "text" },
  { key: "domain", label: "Domain", kind: "text" },
  { key: "headquarters_city", label: "HQ city", kind: "text" },
  { key: "headquarters_country", label: "HQ country", kind: "text" },
  {
    key: "employee_count_range",
    label: "Employee count range",
    kind: "text",
    placeholder: "e.g. 51-200",
  },
  {
    key: "annual_revenue_range",
    label: "Annual revenue range",
    kind: "text",
    placeholder: "e.g. $10M-$50M",
  },
];

const DEAL_FIELDS: RecordFieldDef[] = [
  { key: "name", label: "Name", kind: "text" },
  {
    key: "stage",
    label: "Stage",
    kind: "select",
    options: DEAL_STAGES.map((s) => ({ value: s, label: s })),
  },
  { key: "value", label: "Deal value", kind: "number", help: "Dollar amount" },
  {
    key: "amount_cents",
    label: "Amount (cents)",
    kind: "number",
    help: "Alternative to deal value",
  },
  { key: "close_date", label: "Close date", kind: "date" },
  {
    key: "account_slug",
    label: "Account (wiki slug)",
    kind: "fk_slug",
    dbKey: "account_id",
    placeholder: "e.g. acme-corp",
    help: "Wiki-linked account slug — updates Related Entities both halves.",
  },
];

const PROJECT_FIELDS: RecordFieldDef[] = [
  { key: "name", label: "Name", kind: "text" },
  {
    key: "status",
    label: "Status",
    kind: "select",
    options: PROJECT_STATUSES.map((s) => ({
      value: s,
      label: s.charAt(0).toUpperCase() + s.slice(1),
    })),
  },
  { key: "start_date", label: "Start date", kind: "date" },
  { key: "end_date", label: "End date", kind: "date" },
  { key: "classification", label: "Classification", kind: "text" },
  { key: "repos", label: "Repos", kind: "text", placeholder: "comma-separated" },
  { key: "repo_url", label: "Primary repo URL", kind: "text" },
  {
    key: "account_slug",
    label: "Account (wiki slug)",
    kind: "fk_slug",
    dbKey: "account_id",
    placeholder: "e.g. acme-corp",
  },
  {
    key: "deal_slug",
    label: "Deal (wiki slug)",
    kind: "fk_slug",
    dbKey: "deal_id",
    placeholder: "e.g. acme-expansion",
  },
  {
    key: "client_account_slug",
    label: "Client account (wiki slug)",
    kind: "fk_slug",
    dbKey: "client_account_id",
    placeholder: "e.g. client-corp",
    help: "Frontmatter client_account — both halves when re-linked.",
  },
];

const CAMPAIGN_FIELDS: RecordFieldDef[] = [
  { key: "name", label: "Name", kind: "text" },
  { key: "description", label: "Description / summary", kind: "textarea" },
  { key: "goal", label: "Objective / goal", kind: "textarea" },
  {
    key: "status",
    label: "Status",
    kind: "select",
    options: CAMPAIGN_STATUSES.map((s) => ({ value: s, label: s })),
  },
  { key: "start_date", label: "Start date", kind: "date" },
  { key: "end_date", label: "End date", kind: "date" },
];

export const RECORD_UPDATE_FIELDS: Record<EntityTable, RecordFieldDef[]> = {
  contacts: CONTACT_FIELDS,
  accounts: ACCOUNT_FIELDS,
  deals: DEAL_FIELDS,
  projects: PROJECT_FIELDS,
  campaigns: CAMPAIGN_FIELDS,
  // Not wiki-editable — drawer edit is gated on wiki_sync, which these never have.
  territories: [],
  campaign_members: [],
  sdr_prospects: [],
  // Marketing sidebar (Task 7b) — read-only v1, no Cockpit write path yet
  // (the marketing engine's service-role PostgREST is the only writer).
  marketing_content_items: [],
  icp_profiles: [],
};

export function editableFieldsForTable(table: EntityTable): RecordFieldDef[] {
  return RECORD_UPDATE_FIELDS[table] ?? [];
}

/** Normalize a DB value to a string for form inputs. */
export function fieldDisplayValue(
  def: RecordFieldDef,
  record: Record<string, unknown>,
): string {
  if (def.kind === "fk_slug") {
    // Prefer pre-resolved slug (getEntity sets account_slug / deal_slug / …).
    const slug = record[def.key];
    return typeof slug === "string" ? slug : "";
  }
  const col = def.dbKey ?? def.key;
  const raw = record[col];
  if (raw == null) return "";
  if (def.kind === "date" && typeof raw === "string") {
    return raw.slice(0, 10);
  }
  return String(raw);
}
