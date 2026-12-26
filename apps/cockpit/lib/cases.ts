/**
 * Session-JWT server helpers for support cases (T#######, flywheel gap #3 —
 * the support loop) — see
 * supabase/migrations/(earlier migration).
 *
 * Cockpit writes `cases` DIRECTLY under the caller's session JWT (RLS-gated,
 * `is_owner()` — the operator's own session), same discipline as `lib/products.ts`:
 * cases is not one of the six CRM entity tables in `lib/api/entityWrite.ts`
 * (`CRUD_TABLES`), and there is no draft-first/approval governance for a
 * support case the way there is for a product create/rename — a case is
 * ordinary day-to-day support-desk work, not an identity-changing catalog
 * entry (see the migration's judgment call (e)).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

type Sb = SupabaseClient;

export const CASE_STATUSES = ["open", "in_progress", "waiting", "resolved", "closed"] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

export type CaseRecord = {
  id: string;
  short_id: string | null;
  title: string;
  description: string | null;
  status: string;
  account_id: string;
  account_name: string | null;
  project_id: string | null;
  project_name: string | null;
  source_activity_id: string | null;
  resolution: string | null;
  opened_at: string;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
};

export type CaseOutcomeLink = {
  outcome_id: string;
  created_at: string;
  outcome_short_id: string | null;
  outcome_title: string | null;
  outcome_type: string | null;
  outcome_status: string | null;
};

// NOTE: this must be ONE string literal, not `+`-concatenated pieces — postgrest-js
// statically parses the select string at the type level to produce CaseRecord's
// shape, and concatenation widens the literal to `string`, which the parser can't
// read (it falls back to `GenericStringError` and every `as Record<...>` cast below
// stops type-checking). Keep it on one line for that reason.
const CASE_SELECT =
  "id, short_id, title, description, status, account_id, project_id, source_activity_id, resolution, opened_at, resolved_at, created_at, updated_at, accounts(name), projects(name)";

function errMsg(error: { message?: string } | null, fallback: string): string {
  return error?.message || fallback;
}

function mapCase(row: Record<string, unknown>): CaseRecord {
  const accountRaw = row.accounts as { name?: string | null } | { name?: string | null }[] | null;
  const account = Array.isArray(accountRaw) ? accountRaw[0] : accountRaw;
  const projectRaw = row.projects as { name?: string | null } | { name?: string | null }[] | null;
  const project = Array.isArray(projectRaw) ? projectRaw[0] : projectRaw;
  return {
    id: String(row.id),
    short_id: (row.short_id as string | null) ?? null,
    title: String(row.title),
    description: (row.description as string | null) ?? null,
    status: String(row.status),
    account_id: String(row.account_id),
    account_name: account?.name ?? null,
    project_id: (row.project_id as string | null) ?? null,
    project_name: project?.name ?? null,
    source_activity_id: (row.source_activity_id as string | null) ?? null,
    resolution: (row.resolution as string | null) ?? null,
    opened_at: String(row.opened_at),
    resolved_at: (row.resolved_at as string | null) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export async function listCases(
  sb: Sb,
  filters: {
    status?: string;
    accountId?: string;
    projectId?: string;
    outcomeId?: string;
    q?: string;
    limit?: number;
  } = {},
): Promise<CaseRecord[]> {
  let caseIdFilter: string[] | null = null;
  if (filters.outcomeId) {
    const { data, error } = await sb
      .from("case_outcomes")
      .select("case_id")
      .eq("outcome_id", filters.outcomeId);
    if (error) throw new Error(errMsg(error, "case_outcomes lookup failed"));
    caseIdFilter = (data ?? []).map((r) => r.case_id as string);
    if (caseIdFilter.length === 0) return [];
  }

  let q = sb.from("cases").select(CASE_SELECT).order("updated_at", { ascending: false });
  if (filters.status) q = q.eq("status", filters.status);
  if (filters.accountId) q = q.eq("account_id", filters.accountId);
  if (filters.projectId) q = q.eq("project_id", filters.projectId);
  if (caseIdFilter) q = q.in("id", caseIdFilter);
  if (filters.q) {
    const needle = filters.q.trim();
    if (needle) q = q.ilike("title", `%${needle}%`);
  }
  q = q.limit(Math.min(Math.max(filters.limit || 500, 1), 2000));

  const { data, error } = await q;
  if (error) throw new Error(errMsg(error, "cases list failed"));
  return (data ?? []).map((r) => mapCase(r as Record<string, unknown>));
}

export async function getCase(sb: Sb, id: string): Promise<CaseRecord | null> {
  const { data, error } = await sb.from("cases").select(CASE_SELECT).eq("id", id).maybeSingle();
  if (error) throw new Error(errMsg(error, "case lookup failed"));
  return data ? mapCase(data as Record<string, unknown>) : null;
}

export async function createCase(
  sb: Sb,
  input: {
    title: string;
    description?: string | null;
    accountId: string;
    projectId?: string | null;
    sourceActivityId?: string | null;
    status?: string | null;
  },
): Promise<CaseRecord> {
  const title = input.title.trim();
  if (!title) throw new Error("title required");
  if (!input.accountId) throw new Error("account_id required");
  const status = (input.status || "open").trim();
  if (!(["open", "in_progress", "waiting"] as readonly string[]).includes(status)) {
    throw new Error("status must be one of open, in_progress, waiting on create");
  }

  const { data, error } = await sb
    .from("cases")
    .insert({
      title,
      description: input.description || null,
      status,
      account_id: input.accountId,
      project_id: input.projectId || null,
      source_activity_id: input.sourceActivityId || null,
    })
    .select(CASE_SELECT)
    .single();
  if (error) throw new Error(errMsg(error, "case create failed"));
  return mapCase(data as Record<string, unknown>);
}

/**
 * Update non-identity fields. Moving `status` into resolved/closed without
 * an explicit `resolvedAt` stamps it with now() — the migration's CHECK
 * constraint requires resolved_at on any resolved/closed row (same reasoning
 * as caseTools.ts's MCP case_update).
 */
export async function updateCase(
  sb: Sb,
  id: string,
  fields: {
    title?: string;
    description?: string | null;
    status?: string;
    projectId?: string | null;
    sourceActivityId?: string | null;
    resolution?: string | null;
    resolvedAt?: string | null;
  },
): Promise<CaseRecord> {
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (fields.title !== undefined && fields.title.trim()) patch.title = fields.title.trim();
  if (fields.description !== undefined) patch.description = fields.description || null;
  if (fields.projectId !== undefined) patch.project_id = fields.projectId || null;
  if (fields.sourceActivityId !== undefined) patch.source_activity_id = fields.sourceActivityId || null;
  if (fields.resolution !== undefined) patch.resolution = fields.resolution || null;

  if (fields.status !== undefined) {
    if (!(CASE_STATUSES as readonly string[]).includes(fields.status)) {
      throw new Error(`status must be one of ${CASE_STATUSES.join(" | ")}`);
    }
    patch.status = fields.status;
    if (fields.status === "resolved" || fields.status === "closed") {
      patch.resolved_at = fields.resolvedAt || new Date().toISOString();
    } else if (fields.resolvedAt !== undefined) {
      patch.resolved_at = fields.resolvedAt || null;
    }
  } else if (fields.resolvedAt !== undefined) {
    patch.resolved_at = fields.resolvedAt || null;
  }

  const { data, error } = await sb.from("cases").update(patch).eq("id", id).select(CASE_SELECT).single();
  if (error) throw new Error(errMsg(error, "case update failed"));
  return mapCase(data as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// case_outcomes: cases <-> engagement_outcomes join
// ---------------------------------------------------------------------------

const CASE_OUTCOME_SELECT =
  "outcome_id, created_at, engagement_outcomes(short_id, title, type, status)";

function mapCaseOutcome(row: Record<string, unknown>): CaseOutcomeLink {
  const outcomeRaw = row.engagement_outcomes as
    | { short_id?: string | null; title?: string | null; type?: string | null; status?: string | null }
    | { short_id?: string | null; title?: string | null; type?: string | null; status?: string | null }[]
    | null;
  const outcome = Array.isArray(outcomeRaw) ? outcomeRaw[0] : outcomeRaw;
  return {
    outcome_id: String(row.outcome_id),
    created_at: String(row.created_at),
    outcome_short_id: outcome?.short_id ?? null,
    outcome_title: outcome?.title ?? null,
    outcome_type: outcome?.type ?? null,
    outcome_status: outcome?.status ?? null,
  };
}

export async function listCaseOutcomes(sb: Sb, caseId: string): Promise<CaseOutcomeLink[]> {
  const { data, error } = await sb
    .from("case_outcomes")
    .select(CASE_OUTCOME_SELECT)
    .eq("case_id", caseId)
    .order("created_at", { ascending: true });
  if (error) throw new Error(errMsg(error, "case_outcomes list failed"));
  return (data ?? []).map((r) => mapCaseOutcome(r as Record<string, unknown>));
}

export async function linkCaseOutcome(
  sb: Sb,
  caseId: string,
  outcomeId: string,
): Promise<{ linked: boolean; already_linked?: boolean }> {
  const { error } = await sb.from("case_outcomes").insert({ case_id: caseId, outcome_id: outcomeId });
  if (error) {
    if (error.code === "23505") return { linked: false, already_linked: true };
    throw new Error(errMsg(error, "case_outcomes link failed"));
  }
  return { linked: true };
}

export async function unlinkCaseOutcome(sb: Sb, caseId: string, outcomeId: string): Promise<void> {
  const { error } = await sb.from("case_outcomes").delete().eq("case_id", caseId).eq("outcome_id", outcomeId);
  if (error) throw new Error(errMsg(error, "case_outcomes unlink failed"));
}
