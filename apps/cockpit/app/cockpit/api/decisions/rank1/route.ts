import { getDecisionsRank1 } from "@/lib/cbmainOps";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/**
 * GET /cockpit/api/decisions/rank1 — read-only Rank-1 (`activity.quality`)
 * shadow decision list (T#######). Sibling of `/cockpit/api/pipeline-health` /
 * `/cockpit/api/deliverables-health`: its own RPC, not folded into
 * `cockpit_data`. No write path exists on this route — decisions here are
 * acted on only through the existing Approvals flow.
 */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const { searchParams } = new URL(request.url);
    const limitRaw = Number(searchParams.get("limit") ?? "200");
    const limit = Number.isFinite(limitRaw) ? limitRaw : 200;
    const rows = await getDecisionsRank1(auth.sb, limit);
    return jsonOk({ ok: true, rows });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
