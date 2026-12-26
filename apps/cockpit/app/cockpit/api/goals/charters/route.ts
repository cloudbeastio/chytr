import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import {
  CHARTER_PERIODS,
  CHARTER_SCOPES,
  CHARTER_SECTION_KINDS,
  GOALS_ROLES,
  type CharterListItem,
} from "@/lib/goals";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SELECT_COLS =
  "id,slug,scope,version,status,title,published_at,published_by,created_at,updated_at,owning_project_id";

function toItem(row: Record<string, unknown>): CharterListItem {
  return {
    id: String(row.id),
    slug: String(row.slug ?? ""),
    scope: row.scope as CharterListItem["scope"],
    version: Number(row.version ?? 1),
    status: row.status as CharterListItem["status"],
    title: String(row.title ?? ""),
    published_at: typeof row.published_at === "string" ? row.published_at : null,
    published_by: typeof row.published_by === "string" ? row.published_by : null,
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
    owning_project_id: typeof row.owning_project_id === "string" ? row.owning_project_id : null,
  };
}

function pickCurrent(rows: CharterListItem[]): CharterListItem[] {
  const bySlug = new Map<string, CharterListItem>();
  for (const row of rows) {
    const existing = bySlug.get(row.slug);
    if (!existing) {
      bySlug.set(row.slug, row);
      continue;
    }
    if (existing.status !== "published" && row.status === "published") {
      bySlug.set(row.slug, row);
    }
  }
  return [...bySlug.values()];
}

/** GET /cockpit/api/goals/charters — current published (else latest) per slug; `?project_id=` = desk-scoped via desk_charters(). */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const projectId = (url.searchParams.get("project_id") || "").trim();

  if (projectId) {
    if (!UUID_RE.test(projectId)) return jsonErr("project_id must be a uuid", 400);
    const { data, error } = await auth.sb.rpc("desk_charters", {
      p_desk_id: projectId,
      p_include_values: url.searchParams.get("values") === "1",
    });
    if (error) return jsonErr(error.message, 500);
    const res = (data ?? {}) as Record<string, unknown>;
    if (res.ok === false) {
      const code = String(res.error ?? "desk_charters_failed");
      return jsonErr(code, code === "not_found" ? 404 : 400);
    }
    const rows = Array.isArray(res.charters) ? (res.charters as Record<string, unknown>[]) : [];
    const items = rows.map((r) => ({
      ...toItem(r),
      link: r.link === "contributor" ? ("contributor" as const) : ("owner" as const),
      ...(Array.isArray(r.sections) ? { sections: r.sections } : {}),
      ...(Array.isArray(r.measures) ? { measures: r.measures } : {}),
    }));
    return jsonOk({
      ok: true,
      items,
      total: items.length,
      inherited: res.inherited === true,
      source_desk_id: typeof res.source_desk_id === "string" ? res.source_desk_id : null,
      source_desk_name: typeof res.source_desk_name === "string" ? res.source_desk_name : null,
    });
  }

  const scope = (url.searchParams.get("scope") || "").trim();
  const slug = (url.searchParams.get("slug") || "").trim();
  const status = (url.searchParams.get("status") || "current").trim();

  let q = auth.sb
    .from("charters")
    .select(SELECT_COLS)
    .order("slug")
    .order("version", { ascending: false });
  if (scope) q = q.eq("scope", scope);
  if (slug) q = q.eq("slug", slug);
  if (status && status !== "all" && status !== "current") q = q.eq("status", status);

  const { data, error } = await q;
  if (error) return jsonErr(error.message, 500);

  let items = (data || []).map((r) => toItem(r as Record<string, unknown>));
  if (!status || status === "current") items = pickCurrent(items);
  return jsonOk({ ok: true, items, total: items.length });
}

type ProposeSection = { kind?: string; sort_order?: number; body?: string };
type ProposeMeasure = {
  metric_key?: string;
  metric_version?: number;
  filters?: Record<string, unknown>;
  target?: number;
  threshold?: number;
  period?: string;
  accountable_role?: string;
  sort_order?: number;
};

type ProposeBody = {
  slug?: string;
  scope?: string;
  title?: string;
  sections?: ProposeSection[];
  measures?: ProposeMeasure[];
  method_task_ids?: string[];
  obstacle_task_ids?: string[];
  summary?: string;
  owning_project_id?: string | null;
  contributor_project_ids?: string[];
};

/** POST — propose a draft charter version + publish approval, atomically via charter_propose_version. Never publishes inline. */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const body = await readJson<ProposeBody>(request);
  const slug = (body?.slug || "").trim().toLowerCase();
  const scope = (body?.scope || "").trim();
  const title = (body?.title || "").trim();
  if (!slug || !scope || !title) return jsonErr("slug, scope and title are required", 400);
  if (!(CHARTER_SCOPES as readonly string[]).includes(scope)) {
    return jsonErr(`scope must be one of ${CHARTER_SCOPES.join(", ")}`, 400);
  }

  const sections = Array.isArray(body?.sections) ? body.sections : [];
  const validSections = sections
    .filter(
      (s) => s.kind && (CHARTER_SECTION_KINDS as readonly string[]).includes(s.kind) && String(s.body || "").trim(),
    )
    .map((s) => ({
      kind: s.kind,
      sort_order: s.sort_order ?? 0,
      body: String(s.body || "").trim(),
    }));

  const measures = Array.isArray(body?.measures) ? body.measures : [];
  const validMeasures = measures
    .filter(
      (m) =>
        m.metric_key &&
        Number.isFinite(Number(m.metric_version)) &&
        m.period &&
        (CHARTER_PERIODS as readonly string[]).includes(m.period) &&
        m.accountable_role &&
        (GOALS_ROLES as readonly string[]).includes(m.accountable_role),
    )
    .map((m) => ({
      metric_key: m.metric_key,
      metric_version: Number(m.metric_version),
      filters: m.filters && typeof m.filters === "object" && !Array.isArray(m.filters) ? m.filters : {},
      target: m.target ?? null,
      threshold: m.threshold ?? null,
      period: m.period,
      accountable_role: m.accountable_role,
      sort_order: m.sort_order ?? 0,
    }));

  const ids = (v: unknown) =>
    (Array.isArray(v) ? v : []).filter((id): id is string => typeof id === "string" && !!id);

  const payload: Record<string, unknown> = {
    slug,
    scope,
    title,
    sections: validSections,
    measures: validMeasures,
    method_task_ids: ids(body?.method_task_ids),
    obstacle_task_ids: ids(body?.obstacle_task_ids),
    ...((body?.summary || "").trim() ? { summary: (body?.summary || "").trim() } : {}),
  };
  // Omit = carry forward (server semantics); only pass when the caller supplied them.
  if (body && "owning_project_id" in body) {
    const o = body.owning_project_id;
    if (o !== null && (typeof o !== "string" || !UUID_RE.test(o))) {
      return jsonErr("owning_project_id must be a uuid or null", 400);
    }
    payload.owning_project_id = o;
  }
  if (body && Array.isArray(body.contributor_project_ids)) {
    const list = ids(body.contributor_project_ids);
    if (list.some((id) => !UUID_RE.test(id))) {
      return jsonErr("contributor_project_ids must be uuids", 400);
    }
    payload.contributor_project_ids = list;
  }

  const { data, error } = await auth.sb.rpc("charter_propose_version", {
    p_payload: payload,
    p_requested_by: "cockpit:goals",
  });
  if (error) return jsonErr(error.message, 500);
  const res = (data ?? {}) as Record<string, unknown>;
  if (res.ok === false) {
    const code = String(res.error ?? "propose_failed");
    const msg = typeof res.message === "string" && res.message ? `${code}: ${res.message}` : code;
    return jsonErr(msg, code === "forbidden" ? 403 : 400);
  }
  return jsonOk(res);
}
