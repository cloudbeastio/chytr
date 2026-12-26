// Goose Show (T#######, design §5.2): the single typed allowlist of list filters per key.
// The engine validates SHAPE here before emitting a `data-show` part. POST /cockpit/api/goose/show
// (App API lane) re-validates with the same function and queries under the user's session (RLS).
// Every column below was checked against the QA catalog on 2026-12-18.
import { z } from "zod";
import type { GooseShowKey, GooseShowPayload } from "@/lib/goose/contracts";

export type ShowFilterOp = "eq" | "ilike" | "in" | "gte" | "lte";
export type ShowFilterType = "text" | "enum" | "uuid" | "boolean" | "number" | "date";
export interface ShowFilterDef {
  column: string;
  op: ShowFilterOp;
  type: ShowFilterType;
  values?: readonly string[];
  description: string;
}
export interface ShowSpec {
  key: GooseShowKey;
  table: string;
  capabilityKey: string;
  labelColumn: string;
  columns: readonly string[];
  orderBy: { column: string; ascending: boolean };
  filters: Record<string, ShowFilterDef>;
}

export const GOOSE_SHOW_KEYS: readonly GooseShowKey[] = [
  "deals", "accounts", "contacts", "tasks", "approvals", "activities", "campaigns", "projects",
];
export const SHOW_MAX_RECORD_REFS = 50;
export const SHOW_TITLE_MAX = 120;
const SHOW_TEXT_MAX = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const RELATIONSHIPS = ["cold", "warm", "partner", "customer", "personal"] as const;
const TASK_STATUSES = ["backlog", "todo", "doing", "review", "stuck", "done", "cancelled"] as const;
const APPROVAL_STATUSES = ["pending", "approved", "rejected", "expired", "superseded"] as const;
const PROJECT_CLASSES = ["internal", "client", "partner"] as const;

function f(column: string, op: ShowFilterOp, type: ShowFilterType, description: string, values?: readonly string[]): ShowFilterDef {
  return values ? { column, op, type, values, description } : { column, op, type, description };
}

export const SHOW_SPECS: Record<GooseShowKey, ShowSpec> = {
  deals: {
    key: "deals", table: "deals", capabilityKey: "deals", labelColumn: "name",
    columns: ["id", "name", "stage", "status", "value", "close_date", "account_id", "updated_at"],
    orderBy: { column: "updated_at", ascending: false },
    filters: {
      name_contains: f("name", "ilike", "text", "deal name contains"),
      stage: f("stage", "eq", "text", "pipeline stage, exact"),
      status: f("status", "eq", "text", "deal status, exact"),
      closed: f("closed", "eq", "boolean", "true for closed deals"),
      account_id: f("account_id", "eq", "uuid", "deals of one account"),
      campaign_id: f("campaign_id", "eq", "uuid", "deals of one campaign"),
      min_value: f("value", "gte", "number", "value at least"),
      max_value: f("value", "lte", "number", "value at most"),
      close_date_from: f("close_date", "gte", "date", "close date on or after"),
      close_date_to: f("close_date", "lte", "date", "close date on or before"),
      forecast_category: f("forecast_category", "eq", "text", "forecast category, exact"),
    },
  },
  accounts: {
    key: "accounts", table: "accounts", capabilityKey: "accounts", labelColumn: "name",
    columns: ["id", "name", "industry", "lifecycle_stage", "customer_status", "icp_tier", "updated_at"],
    orderBy: { column: "name", ascending: true },
    filters: {
      name_contains: f("name", "ilike", "text", "account name contains"),
      industry: f("industry", "ilike", "text", "industry contains"),
      lifecycle_stage: f("lifecycle_stage", "eq", "text", "lifecycle stage, exact"),
      customer_status: f("customer_status", "eq", "text", "customer status, exact"),
      partner_status: f("partner_status", "eq", "text", "partner status, exact"),
      icp_tier: f("icp_tier", "eq", "text", "ICP tier, exact"),
      relationship: f("relationship", "eq", "enum", "relationship", RELATIONSHIPS),
    },
  },
  contacts: {
    key: "contacts", table: "contacts", capabilityKey: "contacts", labelColumn: "full_name",
    columns: ["id", "full_name", "title", "email", "account_id", "relationship", "updated_at"],
    orderBy: { column: "full_name", ascending: true },
    filters: {
      name_contains: f("full_name", "ilike", "text", "contact name contains"),
      title_contains: f("title", "ilike", "text", "job title contains"),
      account_id: f("account_id", "eq", "uuid", "contacts of one account"),
      lifecycle_stage: f("lifecycle_stage", "eq", "text", "lifecycle stage, exact"),
      seniority: f("seniority", "eq", "text", "seniority, exact"),
      relationship: f("relationship", "eq", "enum", "relationship", RELATIONSHIPS),
    },
  },
  tasks: {
    key: "tasks", table: "tasks", capabilityKey: "tasks", labelColumn: "title",
    columns: ["id", "short_id", "title", "status", "priority", "due_date", "project_id", "domain", "updated_at"],
    orderBy: { column: "updated_at", ascending: false },
    filters: {
      title_contains: f("title", "ilike", "text", "task title contains"),
      status: f("status", "in", "enum", "one status or a list of statuses", TASK_STATUSES),
      project_id: f("project_id", "eq", "uuid", "tasks of one desk or project"),
      domain: f("domain", "eq", "text", "business domain code"),
      due_before: f("due_date", "lte", "date", "due on or before"),
      due_after: f("due_date", "gte", "date", "due on or after"),
      assignee_type: f("assignee_type", "eq", "text", "assignee type, exact"),
      task_type: f("task_type", "eq", "text", "task type, exact"),
    },
  },
  approvals: {
    key: "approvals", table: "approvals", capabilityKey: "approvals", labelColumn: "title",
    columns: ["id", "title", "item_type", "status", "priority_tier", "created_at"],
    orderBy: { column: "created_at", ascending: false },
    filters: {
      title_contains: f("title", "ilike", "text", "approval title contains"),
      status: f("status", "eq", "enum", "approval status", APPROVAL_STATUSES),
      item_type: f("item_type", "eq", "text", "item type, exact"),
      item_type_contains: f("item_type", "ilike", "text", "item type contains"),
      priority_tier: f("priority_tier", "eq", "text", "priority tier, exact"),
      created_after: f("created_at", "gte", "date", "created on or after"),
    },
  },
  activities: {
    key: "activities", table: "activities", capabilityKey: "activities", labelColumn: "summary",
    columns: ["id", "summary", "type", "source", "occurred_at", "deal_id", "project_id"],
    orderBy: { column: "occurred_at", ascending: false },
    filters: {
      summary_contains: f("summary", "ilike", "text", "summary contains"),
      type: f("type", "eq", "text", "activity type, exact (for example meeting_note, email)"),
      source: f("source", "eq", "text", "source, exact (for example gmail)"),
      deal_id: f("deal_id", "eq", "uuid", "activities of one deal"),
      project_id: f("project_id", "eq", "uuid", "activities of one project"),
      occurred_after: f("occurred_at", "gte", "date", "occurred on or after"),
      occurred_before: f("occurred_at", "lte", "date", "occurred on or before"),
    },
  },
  campaigns: {
    key: "campaigns", table: "campaigns", capabilityKey: "campaigns", labelColumn: "name",
    columns: ["id", "name", "status", "campaign_type", "start_date", "end_date", "updated_at"],
    orderBy: { column: "updated_at", ascending: false },
    filters: {
      name_contains: f("name", "ilike", "text", "campaign name contains"),
      status: f("status", "eq", "text", "campaign status, exact"),
      campaign_type: f("campaign_type", "eq", "text", "campaign type, exact"),
      start_after: f("start_date", "gte", "date", "starts on or after"),
      end_before: f("end_date", "lte", "date", "ends on or before"),
    },
  },
  projects: {
    key: "projects", table: "projects", capabilityKey: "projects", labelColumn: "name",
    columns: ["id", "name", "status", "classification", "domain", "account_id", "updated_at"],
    orderBy: { column: "updated_at", ascending: false },
    filters: {
      name_contains: f("name", "ilike", "text", "project name contains"),
      status: f("status", "eq", "text", "project status, exact"),
      classification: f("classification", "eq", "enum", "who the work is for", PROJECT_CLASSES),
      domain: f("domain", "eq", "text", "business domain code"),
      account_id: f("account_id", "eq", "uuid", "projects of one account"),
      client_account_id: f("client_account_id", "eq", "uuid", "projects run for one client account"),
      active_client: f("active_client", "eq", "boolean", "true for active client projects"),
    },
  },
};

export const showInputSchema = z.object({
  key: z.enum(["deals", "accounts", "contacts", "tasks", "approvals", "activities", "campaigns", "projects"]),
  filters: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]))
    .default({}),
  record_refs: z
    .array(z.object({ table: z.string(), id: z.string() }))
    .max(SHOW_MAX_RECORD_REFS)
    .optional(),
  title: z.string().max(SHOW_TITLE_MAX).optional(),
});

export type ShowValidation = { ok: true; payload: GooseShowPayload } | { ok: false; error: string };

const TYPE_WORDS: Record<ShowFilterType, string> = {
  text: "text",
  enum: "one of the listed values",
  uuid: "a uuid",
  boolean: "true or false",
  number: "a number",
  date: "a date",
};

function filterValueOk(def: ShowFilterDef, value: string | number | boolean | string[]): boolean {
  if (Array.isArray(value)) {
    if (def.op !== "in" || value.length === 0 || value.length > 20) return false;
    if (def.type === "enum") return value.every((v) => (def.values ?? []).includes(v));
    return value.every((v) => typeof v === "string" && v.length > 0 && v.length <= SHOW_TEXT_MAX);
  }
  switch (def.type) {
    case "text":
      return typeof value === "string" && value.trim().length > 0 && value.length <= SHOW_TEXT_MAX;
    case "enum":
      return typeof value === "string" && (def.values ?? []).includes(value);
    case "uuid":
      return typeof value === "string" && UUID_RE.test(value);
    case "boolean":
      return typeof value === "boolean";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "date":
      return typeof value === "string" && value.length <= 40 && !Number.isNaN(Date.parse(value));
  }
}

/** Shape validation only. Never throws. Returns a clean payload holding known fields only. */
export function validateShowPayload(input: unknown): ShowValidation {
  const parsed = showInputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { ok: false, error: `invalid show payload: ${first ? first.message : "bad shape"}` };
  }
  const { key, filters, record_refs, title } = parsed.data;
  const spec = SHOW_SPECS[key];
  for (const [name, value] of Object.entries(filters)) {
    const def = Object.prototype.hasOwnProperty.call(spec.filters, name) ? spec.filters[name] : undefined;
    if (!def) return { ok: false, error: `unknown filter "${name}" for ${key}` };
    if (!filterValueOk(def, value)) {
      const hint = def.type === "enum" ? `one of ${(def.values ?? []).join(", ")}` : TYPE_WORDS[def.type];
      return { ok: false, error: `filter "${name}" for ${key} must be ${hint}` };
    }
  }
  if (record_refs) {
    for (const ref of record_refs) {
      if (!(GOOSE_SHOW_KEYS as readonly string[]).includes(ref.table)) {
        return { ok: false, error: `record_refs table "${ref.table}" is not a show key` };
      }
      if (!UUID_RE.test(ref.id)) return { ok: false, error: "record_refs id must be a uuid" };
    }
  }
  const payload: GooseShowPayload = { key, filters: { ...filters } };
  if (record_refs && record_refs.length) payload.record_refs = record_refs.map((r) => ({ table: r.table, id: r.id }));
  const cleanTitle = title?.trim();
  if (cleanTitle) payload.title = cleanTitle;
  return { ok: true, payload };
}

/** One line per key for the tool description. */
export function describeShowSpecs(): string {
  return GOOSE_SHOW_KEYS.map((key) => {
    const parts = Object.entries(SHOW_SPECS[key].filters).map(([name, def]) =>
      def.type === "enum" ? `${name} (${(def.values ?? []).join("|")})` : `${name} (${def.type})`,
    );
    return `${key}: ${parts.join(", ")}`;
  }).join("\n");
}
