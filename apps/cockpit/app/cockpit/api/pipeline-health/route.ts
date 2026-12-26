import { getMeetingPipelineHealth } from "@/lib/cbmainOps";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/**
 * GET /cockpit/api/pipeline-health — the two-lane Meeting Pipeline Health
 * surface (meeting-ingest + sync drift). Sibling of `/cockpit/api/health`,
 * kept self-contained per the design doc's build note (§4/§7.7).
 */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const pipeline_health = await getMeetingPipelineHealth(auth.sb);
    return jsonOk({ ok: true, pipeline_health });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
