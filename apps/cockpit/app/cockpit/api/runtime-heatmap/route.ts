import { getRuntimeTaskHeatmap, type HeatmapBucket } from "@/lib/cockpitRuntimeHeatmap";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/** GET /cockpit/api/runtime-heatmap?bucket=day|month|year&role_id=<uuid> — runtime_task_heatmap aggregate (T#######). */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const rawBucket = url.searchParams.get("bucket");
  const bucket: HeatmapBucket =
    rawBucket === "month" || rawBucket === "year" ? rawBucket : "day";
  const roleId = url.searchParams.get("role_id") || null;

  try {
    const data = await getRuntimeTaskHeatmap(auth.sb, { bucket, roleId });
    return jsonOk({ ok: true, data });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const missing =
      /runtime_task_heatmap/i.test(msg) &&
      (/does not exist|Could not find|PGRST202|42883/i.test(msg) ||
        /function/i.test(msg));
    return jsonErr(
      missing
        ? "runtime_task_heatmap RPC not applied yet — merge migration 20260926234500"
        : msg,
      missing ? 503 : 500,
    );
  }
}
