/**
 * DB-direct field registry (W3-A Cockpit CRUD) — the parallel to
 * `recordUpdateFields.ts` for the `entity_create` / `apply_field_write`
 * routes. Kept as a separate file rather than extending
 * `RECORD_UPDATE_FIELDS` in place: the wiki-first edit form
 * (`EntityEditForm` -> `record-update` edge fn) was retired in the DB-SoT
 * cutover (see `(internal design doc)`
 * §C7) — the Cockpit entity drawer now always writes DB-direct via
 * `EntityDbEditForm`. `recordUpdateFields.ts` itself is kept (this file still
 * imports its shared enums/types), but its edge-fn client and consuming form
 * are gone. A shared field list would risk a resurrected wiki-path silently
 * picking up a `name` field it can't write (accounts' `name` is the wiki H1,
 * not a form field there) or a fk_slug shape the edge fn doesn't expect.
 *
 * `fk_slug` fields here always key = the real DB column (`account_id`,
 * `deal_id`, ...) — no separate `dbKey` indirection needed, because
 * `apply_field_write`/`entity_create` write DB columns directly. The value a
 * form submits for an fk_slug field is `{ slug: "<wiki-slug-or-db-slug>" }`,
 * resolved server-side against that table's `slug` column
 * (lib/api/entityWrite.ts `resolveFieldValue` — every entity table has
 * carried a unique, immutable `slug` since
 * supabase/migrations/(earlier migration)).
 */
import type { EntityTable } from "@/lib/cbmainOps";
import {
  CAMPAIGN_STATUSES,
  CAMPAIGN_TYPES,
  DEAL_LEAD_SOURCES,
  DEAL_STAGES,
  DEAL_STATUSES,
  PROJECT_STATUSES,
  RELATIONSHIPS,
  dealLeadSourceLabel,
  relationshipLabel,
  type FieldKind,
  type RecordFieldDef,
} from "@/lib/recordUpdateFields";

export type { FieldKind, RecordFieldDef };

/** T####### — relationship + note, shared by contacts and accounts. */
const RELATIONSHIP_DB_FIELDS: RecordFieldDef[] = [
  {
    key: "relationship",
    label: "Relationship",
    kind: "select",
    options: RELATIONSHIPS.map((r) => ({ value: r, label: relationshipLabel(r) })),
    help: "Warm / partner / customer / personal are skipped by every outreach pull (SDR, campaign adds, sequence exports).",
  },
  {
    key: "relationship_note",
    label: "Relationship note",
    kind: "textarea",
    placeholder: "e.g. referral partner — intro'd Acme Co",
  },
];

const ACCOUNT_DB_FIELDS: RecordFieldDef[] = [
  { key: "name", label: "Name", kind: "text" },
  { key: "summary", label: "Summary", kind: "textarea" },
  { key: "industry", label: "Industry", kind: "text" },
  { key: "website", label: "Website", kind: "text" },
  { key: "domain", label: "Domain", kind: "text" },
  { key: "headquarters_city", label: "HQ city", kind: "text" },
  { key: "headquarters_country", label: "HQ country", kind: "text" },
  {
    key: "lifecycle_stage",
    label: "Lifecycle stage",
    kind: "text",
    placeholder: "e.g. lead, customer, cancelled",
    help: "Free-text against a DB CHECK — see (internal agent config)",
  },
  ...RELATIONSHIP_DB_FIELDS,
];

const CONTACT_DB_FIELDS: RecordFieldDef[] = [
  { key: "full_name", label: "Full name", kind: "text" },
  { key: "first_name", label: "First name", kind: "text" },
  { key: "last_name", label: "Last name", kind: "text" },
  { key: "email", label: "Email", kind: "text" },
  { key: "title", label: "Title", kind: "text" },
  { key: "location", label: "Location", kind: "text" },
  { key: "linkedin_url", label: "LinkedIn URL", kind: "text" },
  { key: "summary", label: "Summary", kind: "textarea" },
  {
    key: "lifecycle_stage",
    label: "Lifecycle stage",
    kind: "text",
    placeholder: "e.g. lead, customer, cancelled",
  },
  ...RELATIONSHIP_DB_FIELDS,
  {
    key: "account_id",
    label: "Account",
    kind: "fk_slug",
    fkTable: "accounts",
    help: "Where this person works. Type to search; the slug is resolved for you.",
  },
];

const DEAL_DB_FIELDS: RecordFieldDef[] = [
  { key: "name", label: "Name", kind: "text" },
  {
    key: "stage",
    label: "Pipeline stage",
    kind: "select",
    options: DEAL_STAGES.map((s) => ({ value: s, label: s })),
    help: "Wiki-facing pipeline stage ((internal agent config)).",
  },
  {
    key: "status",
    label: "Status",
    kind: "select",
    options: DEAL_STATUSES.map((s) => ({ value: s, label: s })),
    help: "cb-main deals.status — open/won/lost/stalled.",
  },
  { key: "value", label: "Deal value", kind: "number", help: "Dollar amount" },
  { key: "amount_cents", label: "Amount (cents)", kind: "number" },
  { key: "close_date", label: "Close date", kind: "date" },
  {
    key: "lead_source",
    label: "Lead source",
    kind: "select",
    options: DEAL_LEAD_SOURCES.map((s) => ({ value: s, label: dealLeadSourceLabel(s) })),
    help: "Channel that produced this deal (T#######). Leave blank if unknown.",
  },
  {
    key: "account_id",
    label: "Account (sold-to)",
    kind: "fk_slug",
    fkTable: "accounts",
  },
  // The party columns (party-roles Phase 1b, 20260809174600). Offered here for
  // the same reason ProjectEditForm offers them: they exist on the table and had
  // no editor anywhere in Cockpit, and a picker for one account FK beside
  // nothing for another is the confusing half-fix.
  {
    key: "end_customer_account_id",
    label: "End customer account",
    kind: "fk_slug",
    fkTable: "accounts",
  },
  {
    key: "bill_to_account_id",
    label: "Bill-to account",
    kind: "fk_slug",
    fkTable: "accounts",
  },
  {
    key: "referring_partner_account_id",
    label: "Referring partner account",
    kind: "fk_slug",
    fkTable: "accounts",
  },
  {
    key: "campaign_id",
    label: "Campaign",
    kind: "fk_slug",
    fkTable: "campaigns",
    help: "Sales motion this deal belongs to ((internal agent config)).",
  },
  // T####### — Globex / ARMBAR first-class fields (not agent_state).
  {
    key: "deal_summary",
    label: "Deal summary",
    kind: "textarea",
    help: "Concise 2–4 sentence Globex deal state.",
  },
  {
    key: "deal_details",
    label: "Deal details log",
    kind: "textarea",
    help: 'Dated append log. Convention: one line per entry as "[YYYY-MM-DD] - update".',
  },
  {
    key: "product_offering",
    label: "Product offering (JSON)",
    kind: "json",
    help: 'jsonb array of {name, pricing, notes}. Example: [{"name":"Platform","pricing":"$X/mo","notes":""}]',
  },
  {
    key: "strategic_questions",
    label: "Strategic questions",
    kind: "textarea",
    help: "Open strategic questions (one per line is fine). Prefer this column over scorecard blob for UI edit.",
  },
  {
    key: "next_steps",
    label: "Next steps",
    kind: "textarea",
    help: "Agreed next steps (one per line is fine). Prefer this column over scorecard blob for UI edit.",
  },
  {
    key: "scorecard",
    label: "ARMBAR scorecard (JSON)",
    kind: "json",
    help:
      "ARMBAR JSON (schema_version 1, methodology armbar_v1). Prefer MCP deal_scorecard_set — mirrors probability → forecast_percentage. Pillars authority|requirement|moment|budget|approach|risks: {score,max,factors,justification}.",
  },
];

const PROJECT_DB_FIELDS: RecordFieldDef[] = [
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
  {
    key: "account_id",
    label: "Account (sold-to)",
    kind: "fk_slug",
    fkTable: "accounts",
  },
  {
    key: "deal_id",
    label: "Deal",
    kind: "fk_slug",
    fkTable: "deals",
  },
  {
    key: "campaign_id",
    label: "Campaign",
    kind: "fk_slug",
    fkTable: "campaigns",
  },
  {
    key: "client_account_id",
    label: "Client account",
    kind: "fk_slug",
    fkTable: "accounts",
    help: "The account this project is run FOR ((internal agent config)).",
  },
  {
    key: "end_customer_account_id",
    label: "End customer account",
    kind: "fk_slug",
    fkTable: "accounts",
  },
  {
    key: "bill_to_account_id",
    label: "Bill-to account",
    kind: "fk_slug",
    fkTable: "accounts",
  },
];

const CAMPAIGN_DB_FIELDS: RecordFieldDef[] = [
  { key: "name", label: "Name", kind: "text" },
  {
    key: "campaign_type",
    label: "Type",
    kind: "select",
    options: CAMPAIGN_TYPES.map((s) => ({ value: s, label: s.replace(/_/g, " ") })),
    help: "Required — campaigns.campaign_type CHECK (outbound_marketing | internal_initiative).",
  },
  {
    key: "exclude_deals_from_board",
    label: "Filter related deals out of deals view",
    kind: "checkbox",
    help: "When on, deals linked to this campaign are hidden on the Deals board while “Excluded deals” is checked (default).",
  },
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

const TERRITORY_STATUSES = ["active", "inactive"] as const;

const TERRITORY_DB_FIELDS: RecordFieldDef[] = [
  { key: "name", label: "Name", kind: "text" },
  {
    key: "partner_account_id",
    label: "Partner account",
    kind: "fk_slug",
    fkTable: "accounts",
    help: "The channel-partner account this territory belongs to.",
  },
  {
    key: "parent_id",
    label: "Parent territory",
    kind: "fk_slug",
    fkTable: "territories",
    help: "Roll-up parent — LATAM MFG Commercial's parent is LATAM MFG ((internal agent config)).",
  },
  {
    key: "status",
    label: "Status",
    kind: "select",
    options: TERRITORY_STATUSES.map((s) => ({ value: s, label: s })),
  },
  { key: "partner_fy", label: "Partner FY", kind: "text", placeholder: "e.g. FY27" },
];

export const DB_ENTITY_FIELDS: Partial<Record<EntityTable, RecordFieldDef[]>> = {
  accounts: ACCOUNT_DB_FIELDS,
  contacts: CONTACT_DB_FIELDS,
  deals: DEAL_DB_FIELDS,
  projects: PROJECT_DB_FIELDS,
  campaigns: CAMPAIGN_DB_FIELDS,
  territories: TERRITORY_DB_FIELDS,
};

export function dbFieldsForTable(table: EntityTable): RecordFieldDef[] {
  return DB_ENTITY_FIELDS[table] ?? [];
}

/** Required-on-create fields per table (create-only; edit never forces a value). */
const CREATE_REQUIRED: Partial<Record<EntityTable, string[]>> = {
  accounts: ["name"],
  contacts: ["full_name"],
  deals: ["name"],
  projects: ["name"],
  campaigns: ["name", "campaign_type"],
  territories: ["name"],
};

export function requiredCreateFields(table: EntityTable): string[] {
  return CREATE_REQUIRED[table] ?? [];
}

/**
 * Display value for a DB-direct field. Differs from
 * `recordUpdateFields.fieldDisplayValue` only for `fk_slug`: this registry's
 * key IS the real column (e.g. `account_id`), so the pre-resolved slug lives
 * on a sibling `<base>_slug` key that `getEntity()` (lib/cbmainOps.ts)
 * already populates for contacts/deals/projects (account_slug, deal_slug,
 * client_account_slug) and that this file's caller additionally populates for
 * territories (partner_account_slug) — see EntityDbEditForm.
 *
 * Not every FK column has such an alias: the party columns
 * (end_customer_account_id, bill_to_account_id, referring_partner_account_id)
 * and territories.parent_id are real columns with no pre-resolved
 * `<base>_slug` sibling, so this returns "" for them even when the row IS
 * linked. `deals.campaign_id` / `projects.campaign_id` get `campaign_slug`
 * from `getEntity()`. `dbFieldFallbackId` below closes the display gap for
 * columns without a slug sibling without touching the write path.
 */
export function dbFieldDisplayValue(
  def: RecordFieldDef,
  record: Record<string, unknown>,
): string {
  if (def.kind === "fk_slug") {
    const aliasKey = `${def.key.replace(/_id$/, "")}_slug`;
    const slug = record[aliasKey];
    return typeof slug === "string" ? slug : "";
  }
  const raw = record[def.key];
  if (def.kind === "checkbox") {
    return raw === true || raw === "true" ? "true" : "false";
  }
  if (def.kind === "json") {
    if (raw == null) return "";
    if (typeof raw === "string") return raw;
    try {
      return JSON.stringify(raw, null, 2);
    } catch {
      return String(raw);
    }
  }
  if (raw == null) return "";
  if (def.kind === "date" && typeof raw === "string") return raw.slice(0, 10);
  return String(raw);
}

/**
 * The raw uuid an `fk_slug` field currently points at, for DISPLAY ONLY.
 *
 * `dbFieldDisplayValue` returns the pre-resolved slug when the record carries a
 * `<base>_slug` alias, and "" when it does not. Passing this uuid to
 * `EntitySelect`'s `resolveId` lets the picker fetch and show the real name in
 * that second case, instead of an empty box that reads as "not linked" and
 * invites re-picking over a live relationship.
 *
 * It is never a committed value: the form still submits the slug, so a field the
 * operator does not touch stays undirty and writes nothing.
 */
export function dbFieldFallbackId(
  def: RecordFieldDef,
  record: Record<string, unknown>,
): string | null {
  if (def.kind !== "fk_slug") return null;
  const raw = record[def.key];
  return typeof raw === "string" && raw ? raw : null;
}
