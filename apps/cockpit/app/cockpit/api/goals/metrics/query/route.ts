import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import type { MetricQueryResult } from "@/lib/goals";

/** GET /cockpit/api/goals/metrics/query?key=… — proxy to public.metric_query(). */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const key = (url.searchParams.get("key") || "").trim();
  if (!key) return jsonErr("key is required", 400);

  const period = (url.searchParams.get("period") || "").trim() || null;
  const lookbackRaw = (url.searchParams.get("lookback_days") || "").trim();
  const filters: Record<string, unknown> = {};
  if (lookbackRaw) {
    const n = Number(lookbackRaw);
    if (!Number.isFinite(n) || n <= 0) return jsonErr("lookback_days must be a positive integer", 400);
    filters.lookback_days = Math.floor(n);
  }

  const { data, error } = await auth.sb.rpc("metric_query", {
    p_key: key,
    p_filters: filters,
    p_period: period,
  });
  if (error) return jsonErr(error.message, 500);
  return jsonOk({ ok: true, result: data as MetricQueryResult });
}
