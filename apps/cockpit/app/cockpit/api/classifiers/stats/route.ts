import { getClassifierStats } from "@/lib/cbmainOps";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/**
 * GET /cockpit/api/classifiers/stats — read-only per-classifier ("flow")
 * usage stats (T#######). Sibling of `/cockpit/api/decisions/rank1`: its own
 * RPC, not folded into `cockpit_data`. No write path exists on this route.
 */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const flows = await getClassifierStats(auth.sb);
    return jsonOk({ ok: true, flows });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
