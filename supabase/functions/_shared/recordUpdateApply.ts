import type { EntityKind } from "./entityMdPatch.ts";

export type RecordTable =
  | "contacts"
  | "accounts"
  | "deals"
  | "projects"
  | "campaigns";

export type SvcClient = {
  get: (path: string) => Promise<unknown[]>;
  patch: (path: string, data: Record<string, unknown>) => Promise<void>;
};

const PROVENANCE_TABLES = new Set<RecordTable>(["contacts", "accounts"]);

/** Select lists must match live columns (WIKI_SYNC_COL / table shape). */
const TABLE_SELECT: Record<RecordTable, string> = {
  contacts:
    "id,full_name,first_name,last_name,email,title,location,linkedin_url,summary,account_id,field_provenance,extraction_metadata,agent_state",
  accounts:
    "id,name,summary,industry,website,domain,headquarters_city,headquarters_country,employee_count_range,annual_revenue_range,field_provenance,extraction_metadata,agent_state",
  deals:
    "id,name,stage,value,amount_cents,close_date,account_id,agent_state",
  projects:
    "id,name,status,start_date,end_date,classification,repos,repo_url,account_id,deal_id,client_account_id,agent_state",
  campaigns:
    "id,name,description,goal,status,start_date,end_date,metadata",
};

/** jsonb column that carries wiki_sync.source_path per table. */
export const WIKI_SYNC_JSON_COL: Record<RecordTable, string> = {
  contacts: "extraction_metadata",
  accounts: "extraction_metadata",
  deals: "agent_state",
  projects: "agent_state",
  campaigns: "metadata",
};

export function tableToKind(table: RecordTable): EntityKind {
  switch (table) {
    case "contacts":
      return "contact";
    case "accounts":
      return "account";
    case "deals":
      return "deal";
    case "projects":
      return "project";
    case "campaigns":
      return "campaign";
    default: {
      const _exhaustive: never = table;
      return _exhaustive;
    }
  }
}

export function parseRecordTable(raw: string): RecordTable | null {
  const key = raw.trim().toLowerCase();
  switch (key) {
    case "contact":
    case "contacts":
      return "contacts";
    case "account":
    case "accounts":
      return "accounts";
    case "deal":
    case "deals":
      return "deals";
    case "project":
    case "projects":
      return "projects";
    case "campaign":
    case "campaigns":
      return "campaigns";
    default:
      return null;
  }
}

export function resolveWikiPath(row: Record<string, unknown>): string | null {
  const em = row.extraction_metadata as Record<string, unknown> | undefined;
  const as = row.agent_state as Record<string, unknown> | undefined;
  const md = row.metadata as Record<string, unknown> | undefined;
  const wikiSync =
    (em?.wiki_sync as Record<string, unknown> | undefined) ||
    (as?.wiki_sync as Record<string, unknown> | undefined) ||
    (md?.wiki_sync as Record<string, unknown> | undefined);
  const path = wikiSync?.source_path;
  return typeof path === "string" && path.trim() ? path.trim() : null;
}

export function slugFromWikiPath(path: string): string {
  const base = path.split("/").pop() ?? path;
  return base.replace(/\.md$/i, "").toLowerCase();
}

export async function loadRecordRow(
  svc: SvcClient,
  table: RecordTable,
  id: string,
): Promise<Record<string, unknown> | null> {
  const rows = await svc.get(`${table}?id=eq.${id}&select=${TABLE_SELECT[table]}`);
  return (rows[0] as Record<string, unknown>) ?? null;
}

export async function resolveWikiPathForRecordId(
  svc: SvcClient,
  table: RecordTable,
  id: string,
): Promise<string | null> {
  const row = await loadRecordRow(svc, table, id);
  return row ? resolveWikiPath(row) : null;
}

function splitFullName(fullName: string): { first_name: string | null; last_name: string | null } {
  const parts = fullName.trim().split(/\s+/);
  if (parts.length === 1) return { first_name: parts[0], last_name: null };
  return { first_name: parts[0], last_name: parts.slice(1).join(" ") };
}

function computeSeniority(title: string | null): string | null {
  if (!title) return null;
  const t = title.toLowerCase();
  if (/\b(ceo|cro|cto|cfo|chief|president|founder)\b/.test(t)) return "executive";
  if (/\b(vp|vice president|svp|evp)\b/.test(t)) return "vp";
  if (/\b(director|head of)\b/.test(t)) return "director";
  if (/\b(manager|lead|principal)\b/.test(t)) return "manager";
  if (/\b(senior|sr\.?)\b/.test(t)) return "senior";
  return null;
}

function provenanceEntry(source: string): Record<string, unknown> {
  return { source, confidence: 1, at: new Date().toISOString(), signal: "record-update" };
}

function resolveFkId(val: unknown): string | null {
  if (val == null) return null;
  if (typeof val === "object" && val !== null) {
    const o = val as Record<string, unknown>;
    if (typeof o.id === "string") return o.id;
    if (typeof o.uuid === "string") return o.uuid;
  }
  const s = String(val).trim();
  if (!s) return null;
  if (/^[0-9a-f-]{36}$/i.test(s)) return s;
  return null;
}

export function buildDbPatch(
  table: RecordTable,
  row: Record<string, unknown>,
  fields: Record<string, unknown>,
  changedFields: string[],
  clearedFields: string[],
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const touched = new Set([...changedFields, ...clearedFields]);

  for (const field of touched) {
    if (clearedFields.includes(field)) {
      patch[field] = null;
    } else if (field in fields) {
      patch[field] = fields[field];
    }
  }

  if (table === "contacts") {
    if (touched.has("account_id")) {
      const raw = fields.account_id;
      patch.account_id = raw == null ? null : resolveFkId(raw);
    }
    if (touched.has("full_name") && fields.full_name != null && !touched.has("first_name")) {
      const parts = splitFullName(String(fields.full_name));
      if (parts.first_name) patch.first_name = parts.first_name;
      patch.last_name = parts.last_name;
    }
    if (touched.has("title")) {
      if (fields.title == null) {
        patch.seniority = null;
      } else {
        patch.seniority = computeSeniority(String(fields.title));
      }
    }
    if (touched.has("email") && typeof patch.email === "string") {
      patch.email = patch.email.toLowerCase();
    }
  }

  if (table === "deals") {
    if (touched.has("account_id")) {
      const raw = fields.account_id;
      patch.account_id = raw == null ? null : resolveFkId(raw);
    }
    if (touched.has("value") && fields.value != null && !touched.has("amount_cents")) {
      const num = Number(fields.value);
      if (!Number.isNaN(num)) patch.amount_cents = Math.round(num * 100);
    }
    if (touched.has("amount_cents") && fields.amount_cents != null && !touched.has("value")) {
      const cents = Number(fields.amount_cents);
      if (!Number.isNaN(cents)) patch.value = cents / 100;
    }
    if (touched.has("value") && fields.value === null) patch.amount_cents = null;
    if (touched.has("amount_cents") && fields.amount_cents === null) patch.value = null;
  }

  if (table === "projects") {
    for (const fk of ["account_id", "deal_id", "client_account_id"] as const) {
      if (touched.has(fk)) {
        const raw = fields[fk];
        patch[fk] = raw == null ? null : resolveFkId(raw);
      }
    }
  }

  if (PROVENANCE_TABLES.has(table)) {
    const existing =
      (row.field_provenance as Record<string, Record<string, unknown>> | undefined) ?? {};
    const nextProv = { ...existing };
    for (const field of touched) {
      if (clearedFields.includes(field)) {
        nextProv[field] = provenanceEntry("record-update-clear");
      } else {
        nextProv[field] = provenanceEntry("cockpit-ui");
      }
    }
    if (Object.keys(nextProv).length > 0) patch.field_provenance = nextProv;
  }

  patch.updated_at = new Date().toISOString();
  return patch;
}

export async function applyRecordUpdate(
  svc: SvcClient,
  table: RecordTable,
  id: string,
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await svc.patch(`${table}?id=eq.${id}`, patch);
  const rows = await svc.get(`${table}?id=eq.${id}&select=${TABLE_SELECT[table]}`);
  return (rows[0] as Record<string, unknown>) ?? {};
}
