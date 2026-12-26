import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { linkCaseOutcome, listCaseOutcomes } from "@/lib/cases";

/** GET /cockpit/api/cases/:id/outcomes */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const outcomes = await listCaseOutcomes(auth.sb, id);
    return jsonOk({ ok: true, outcomes });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /cockpit/api/cases/:id/outcomes — { outcome_id } — link an outcome.
 * `outcome_id` accepts either a real uuid or a loose EOnnnnnnn short_id (no
 * outcomes list/search UI exists yet — T####### shipped the schema+MCP tools
 * only — so `short_id_resolve` is how a human finds the right row to paste
 * in without hand-copying a uuid out of a SQL client).
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body = await readJson<{ outcome_id?: string }>(request);
  const raw = String(body?.outcome_id || "").trim();
  if (!raw) return jsonErr("outcome_id is required", 400);
  try {
    let outcomeId = raw;
    if (!UUID_RE.test(raw)) {
      const { data, error } = await auth.sb.rpc("short_id_resolve", { p_input: raw });
      if (error) throw error;
      const match = (data as { match?: { entity?: string; id?: string } } | null)?.match;
      if (!match || match.entity !== "engagement_outcome" || !match.id) {
        return jsonErr(`no engagement outcome found for "${raw}" — paste a uuid or an EOnnnnnnn short id`, 404);
      }
      outcomeId = match.id;
    }
    const result = await linkCaseOutcome(auth.sb, id, outcomeId);
    return jsonOk({ ok: true, outcome_id: outcomeId, ...result });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 400);
  }
}
