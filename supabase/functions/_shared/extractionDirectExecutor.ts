/**
 * Direct execution for extraction_router when confidence clears tuned threshold (<1.0).
 */
import { type ExtractionItem } from "./extractionPlan.ts";

type ExtractionDb = {
  from: (table: string) => any;
};

export type DirectApplyOutcome =
  | "applied"
  | "fallback_queue"
  | "unhandled_type";

const CONTACT_COLS = new Set(["title", "phone_primary", "linkedin_url", "lifecycle_stage", "seniority"]);
const ACCOUNT_COLS = new Set([
  "industry",
  "employee_count_range",
  "annual_revenue_range",
  "headquarters_city",
  "headquarters_country",
  "website",
]);

const ALLOWED_LC = new Set([
  "subscriber",
  "lead",
  "mql",
  "sql",
  "opportunity",
  "customer",
  "evangelist",
  "churned",
  "other",
]);

const LC_ORDER: Record<string, number> = {
  subscriber: 0,
  lead: 1,
  mql: 2,
  sql: 3,
  opportunity: 4,
  customer: 5,
  evangelist: 6,
  churned: 7,
  other: 8,
};

function lcRank(s: string): number {
  return LC_ORDER[s] ?? -1;
}

function truthyUuid(s: unknown): string | null {
  const x = typeof s === "string" ? s.trim() : String(s ?? "").trim();
  const re = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return re.test(x) ? x : null;
}

async function detectEntityTable(
  sb: ExtractionDb,
  id: string,
): Promise<"contacts" | "accounts" | null> {
  const { data: c } = await sb.from("contacts").select("id").eq("id", id).limit(1).maybeSingle();
  if (c) return "contacts";
  const { data: a } = await sb.from("accounts").select("id").eq("id", id).limit(1).maybeSingle();
  if (a) return "accounts";
  return null;
}

async function searchEntityExists(sb: ExtractionDb, entityId: string): Promise<boolean> {
  const { data } = await sb.from("search_entities").select("id").eq("id", entityId).limit(1).maybeSingle();
  return Boolean(data);
}

async function mentionExists(
  sb: ExtractionDb,
  activityId: string,
  entityId: string,
  entityType: string,
): Promise<boolean> {
  const { data, error } = await sb.from("mentions").select("id").eq("activity_id", activityId).eq(
    "entity_id",
    entityId,
  ).eq("entity_type", entityType).limit(1).maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

function coerceFieldForTable(table: "contacts" | "accounts", predicate: string): string | null {
  const pred = predicate.trim().toLowerCase();
  if (table === "contacts") {
    if (pred === "title" || pred === "job_title") return "title";
    if (pred === "phone" || pred === "phone_primary") return "phone_primary";
    if (pred === "linkedin_url") return "linkedin_url";
    if (pred === "lifecycle_stage") return "lifecycle_stage";
    if (pred === "seniority") return "seniority";
    return null;
  }
  if (
    pred === "industry" ||
    pred === "employee_count_range" ||
    pred === "annual_revenue_range" ||
    pred === "headquarters_city" ||
    pred === "headquarters_country"
  ) {
    return pred;
  }
  if (pred === "website" && table === "accounts") return "website";
  return null;
}

function stringifyValue(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v.slice(0, 8000);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    return JSON.stringify(v).slice(0, 8000);
  } catch {
    return String(v).slice(0, 8000);
  }
}

async function fetchProvenance(
  sb: ExtractionDb,
  table: "contacts" | "accounts",
  id: string,
): Promise<Record<string, unknown>> {
  const { data, error } = await sb.from(table).select("field_provenance").eq("id", id).maybeSingle();
  if (error) throw error;
  const fp = (data as { field_provenance?: Record<string, unknown> } | null)?.field_provenance;
  return { ...(typeof fp === "object" && fp ? fp : {}) };
}

/**
 * Attempt auto-apply.
 */
export async function tryExtractionDirectApply(
  sb: ExtractionDb,
  item: ExtractionItem,
  ownerUserId: string,
  teamId: string | null,
  activityId: string,
  thresholdAtApply: number,
): Promise<DirectApplyOutcome> {
  const p = item.payload ?? {};

  if (item.action_type === "new_mention") {
    const rawType = String(p.proposed_type ?? "contact").toLowerCase();
    const mapped =
      rawType === "contact" ? "contact"
      : rawType === "account" ? "account"
      : rawType === "person" ? "contact"
      : rawType === "organization" ? "account"
      : null;
    if (!mapped || (mapped !== "contact" && mapped !== "account")) return "fallback_queue";

    const entityId =
      truthyUuid(p.entity_id ?? null) ??
      truthyUuid(p.target_entity_id ?? null) ??
      truthyUuid(p.entity_uuid ?? null);
    if (!entityId || !(await searchEntityExists(sb, entityId))) return "fallback_queue";

    if (await mentionExists(sb, activityId, entityId, mapped)) return "applied";

    const { error } = await sb.from("mentions").insert({
      activity_id: activityId,
      entity_id: entityId,
      entity_type: mapped,
      confidence: item.confidence,
      evidence_excerpt: typeof item.evidence_excerpt === "string"
        ? item.evidence_excerpt.slice(0, 8000)
        : null,
      owner_user_id: ownerUserId,
      team_id: teamId,
    } as never);
    if (error) throw error;

    await sb.from("extraction_auto_apply_audit").insert({
      action_type: "new_mention",
      target_entity_table: mapped === "contact" ? "contacts" : "accounts",
      target_entity_id: entityId,
      source_activity_id: activityId,
      field_name: null,
      old_value: null,
      new_value: { mapped_entity_type: mapped } as never,
      confidence: item.confidence,
      threshold_at_apply: thresholdAtApply,
    } as never);

    return "applied";
  }

  if (item.action_type === "enrich_fact") {
    const target = truthyUuid(p.target_entity_id);
    const predicateRaw = String(p.predicate ?? p.field ?? "");
    if (!target) return "fallback_queue";

    const table = await detectEntityTable(sb, target);
    if (!table) return "fallback_queue";

    const column = coerceFieldForTable(table, predicateRaw);
    if (!column || (table === "contacts" ? !CONTACT_COLS.has(column) : !ACCOUNT_COLS.has(column))) {
      return "fallback_queue";
    }

    const rawNew = stringifyValue(p.value);
    const newLc = column === "lifecycle_stage" && rawNew ? rawNew.trim().toLowerCase() : "";

    let patchVal: string | null = rawNew ?? null;
    if (column === "lifecycle_stage") {
      if (!newLc || !ALLOWED_LC.has(newLc)) return "fallback_queue";
      const { data: row, error: fe } = await sb.from(table).select("lifecycle_stage").eq(
        "id",
        target,
      ).maybeSingle();
      if (fe) throw fe;
      const oldLc = String((row as { lifecycle_stage?: string } | null)?.lifecycle_stage ?? "subscriber")
        .toLowerCase();
      if (newLc === oldLc) return "applied";
      if (ALLOWED_LC.has(oldLc)) {
        if (lcRank(newLc) <= lcRank(oldLc) && newLc !== oldLc) return "fallback_queue";
      }
      patchVal = newLc;
    }

    const { data: prevRow, error: pe } = await sb.from(table).select(column).eq("id", target).maybeSingle();
    if (pe) throw pe;

    const oldRaw = prevRow?.[column as keyof typeof prevRow];
    const oldJson = stringifyValue(oldRaw);

    if (column === "lifecycle_stage") {
      if ((oldJson ?? "").toLowerCase() === (patchVal ?? "").toLowerCase()) return "applied";
    } else if ((oldJson ?? "") === (patchVal ?? "")) {
      return "applied";
    }

    const fp = ({ ...(await fetchProvenance(sb, table, target)) });
    fp[column] = {
      extraction_auto_pass: activityId,
      at: new Date().toISOString(),
      threshold: thresholdAtApply,
    };

    const { error: ue } = await sb.from(table).update({
      [column]: patchVal,
      field_provenance: fp as never,
    } as never).eq("id", target);
    if (ue) throw ue;

    await sb.from("extraction_auto_apply_audit").insert({
      action_type: "enrich_fact",
      target_entity_table: table,
      target_entity_id: target,
      source_activity_id: activityId,
      field_name: column,
      old_value: oldJson != null ? JSON.parse(JSON.stringify(oldJson)) as never : null,
      new_value: patchVal != null ? JSON.parse(JSON.stringify(patchVal)) as never : null,
      confidence: item.confidence,
      threshold_at_apply: thresholdAtApply,
    } as never);

    return "applied";
  }

  console.warn(JSON.stringify({
    evt: "unhandled_direct_action_type",
    action_type: item.action_type,
    activity_id: activityId,
  }));
  return "unhandled_type";
}
