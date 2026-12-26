import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { loadMergeApproval, resolveMergeContext } from "@/lib/api/mergeContext";

/**
 * GET /cockpit/api/approvals/:id/merge-context — resolve BOTH sides of a
 * merge_proposal approval to full entity rows for the side-by-side review:
 * left = the NEW record (item_snapshot.new_contact_id / item_id), right = the
 * candidate (item_snapshot.candidate_entity_id → search_entities →
 * record_table/record_id). Degenerate cases (candidate gone, record deleted,
 * both sides the same row) come back as `degenerate`, not an error status —
 * the UI shows "nothing to merge; reject or dismiss instead".
 */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const approval = await loadMergeApproval(auth.sb, id);
    const context = await resolveMergeContext(auth.sb, approval);
    return jsonOk({ ok: true, approval, ...context });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === "not_found") return jsonErr("approval not found", 404);
    if (msg === "not_merge_proposal") {
      return jsonErr("approval is not a merge_proposal", 400);
    }
    return jsonErr(msg, 500);
  }
}
