import { callTaskCloseGate, describeMergeGateBlock } from "@/lib/api/mergeGate";
import { jsonErr, jsonOk, requireAdmin, requireUser } from "@/lib/api/http";

/**
 * GET /cockpit/api/tasks/:id/merge-gate — read-only PR/CI status for every
 * PR linked to this task, via the `task-close-gate` chokepoint's
 * `action: "context"` (T#######). Never merges, never mutates the task —
 * safe to poll for a "is this ready to close" indicator on the task drawer.
 */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const result = await callTaskCloseGate(auth.sb, "context", id);
    return jsonOk(result);
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

/**
 * POST /cockpit/api/tasks/:id/merge-gate — explicit merge_and_close retry
 * (e.g. "recheck now" after a PR was just merged/fixed on GitHub).
 *
 * Owner|admin only (H3). Nothing from the request body is forwarded: the
 * close gate is ALWAYS respected here (the deliberate bypass is the explicit
 * Close click, POST …/close) and the audit actor is derived by the edge
 * function from the verified session user — never from a client string.
 */
export async function POST(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const result = await callTaskCloseGate(auth.sb, "merge_and_close", id, {
      respectCloseGate: true,
    });
    if (!result.ok) {
      return jsonErr(describeMergeGateBlock(result), 409);
    }
    return jsonOk(result);
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
