import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import type { CharterDetail, CharterListItem, CharterMeasure, MetricQueryResult } from "@/lib/goals";

const CHARTER_COLS =
  "id,slug,scope,version,status,title,published_at,published_by,created_at,updated_at";

function toCharter(row: Record<string, unknown>): CharterListItem {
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
  };
}

/** GET /cockpit/api/goals/charters/:id — sections + measures with live metric_query. */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;
  if (!id) return jsonErr("id is required", 400);

  const { data: charterRow, error: chErr } = await auth.sb
    .from("charters")
    .select(CHARTER_COLS)
    .eq("id", id)
    .maybeSingle();
  if (chErr) return jsonErr(chErr.message, 500);
  if (!charterRow) return jsonErr("not found", 404);

  const [
    { data: sections, error: secErr },
    { data: measures, error: measErr },
    { data: methodTasks, error: mtErr },
    { data: obstacleTasks, error: otErr },
  ] = await Promise.all([
    auth.sb.from("charter_sections").select("id,charter_id,kind,sort_order,body").eq("charter_id", id).order("kind").order("sort_order"),
    auth.sb.from("charter_measures").select("*").eq("charter_id", id).order("sort_order"),
    auth.sb.from("charter_method_tasks").select("task_id").eq("charter_id", id),
    auth.sb.from("charter_obstacle_tasks").select("task_id").eq("charter_id", id),
  ]);
  if (secErr) return jsonErr(secErr.message, 500);
  if (measErr) return jsonErr(measErr.message, 500);
  if (mtErr) return jsonErr(mtErr.message, 500);
  if (otErr) return jsonErr(otErr.message, 500);

  const measuresOut: CharterMeasure[] = await Promise.all(
    (measures || []).map(async (m) => {
      const base: CharterMeasure = {
        id: String(m.id),
        charter_id: String(m.charter_id),
        metric_key: String(m.metric_key),
        metric_version: Number(m.metric_version),
        filters: (m.filters && typeof m.filters === "object" ? m.filters : {}) as Record<string, unknown>,
        target: m.target == null ? null : Number(m.target),
        threshold: m.threshold == null ? null : Number(m.threshold),
        period: m.period,
        accountable_role: m.accountable_role,
        sort_order: Number(m.sort_order ?? 0),
      };
      const { data: metricValue, error: mvErr } = await auth.sb.rpc("metric_query", {
        p_key: m.metric_key,
        p_filters: m.filters ?? {},
        p_period: m.period,
      });
      return {
        ...base,
        metric_value: mvErr
          ? ({ ok: false, error: mvErr.message } as MetricQueryResult)
          : (metricValue as MetricQueryResult),
      };
    }),
  );

  const detail: CharterDetail = {
    charter: toCharter(charterRow as Record<string, unknown>),
    sections: (sections || []) as CharterDetail["sections"],
    measures: measuresOut,
    method_task_ids: (methodTasks || []).map((r) => String(r.task_id)),
    obstacle_task_ids: (obstacleTasks || []).map((r) => String(r.task_id)),
  };
  return jsonOk({ ok: true, ...detail });
}
