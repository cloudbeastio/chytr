import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { unlinkCaseOutcome } from "@/lib/cases";

/** DELETE /cockpit/api/cases/:id/outcomes/:outcomeId — unlink. */
export async function DELETE(
  _request: Request,
  ctx: { params: Promise<{ id: string; outcomeId: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id, outcomeId } = await ctx.params;
  try {
    await unlinkCaseOutcome(auth.sb, id, outcomeId);
    return jsonOk({ ok: true });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 400);
  }
}
