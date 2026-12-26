import {
  getRuntimeTaskHeatmapDrilldown,
  type HeatmapBucket,
} from "@/lib/cockpitRuntimeHeatmap";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/**
 * GET /cockpit/api/runtime-heatmap/drilldown
 *   ?bucket=day|month|year&bucket_start=YYYY-MM-DD&runtime_type=<type or "human" or "null">&role_id=<uuid>
 * The tasks behind one heatmap cell (T#######), aggregated across every
 * runtime of the given TYPE — no single-runtime drilldown any more
 * (T#######: RuntimeHeatmapPanel groups rows by type only). runtime_type
 * omitted/"null" → the "Human / unassigned" row.
 */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const rawBucket = url.searchParams.get("bucket");
  const bucket: HeatmapBucket =
    rawBucket === "month" || rawBucket === "year" ? rawBucket : "day";
  const bucketStart = url.searchParams.get("bucket_start");
  const rawRuntimeType = url.searchParams.get("runtime_type");
  const runtimeType = !rawRuntimeType || rawRuntimeType === "null" ? null : rawRuntimeType;
  const roleId = url.searchParams.get("role_id") || null;

  if (!bucketStart) {
    return jsonErr("bucket_start is required", 400);
  }

  try {
    const data = await getRuntimeTaskHeatmapDrilldown(auth.sb, {
      bucket,
      bucketStart,
      runtimeType,
      roleId,
    });
    return jsonOk({ ok: true, data });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const missing =
      /runtime_task_heatmap_drilldown/i.test(msg) &&
      (/does not exist|Could not find|PGRST202|42883/i.test(msg) ||
        /function/i.test(msg));
    return jsonErr(
      missing
        ? "runtime_task_heatmap_drilldown RPC not applied yet — merge migration 20260926234500"
        : msg,
      missing ? 503 : 500,
    );
  }
}
