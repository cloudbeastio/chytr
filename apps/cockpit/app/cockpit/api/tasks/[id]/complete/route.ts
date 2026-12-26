import { callTaskCloseGate, describeMergeGateBlock } from "@/lib/api/mergeGate";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/**
 * POST /cockpit/api/tasks/:id/complete — doing→done, routed through the
 * `task-close-gate` chokepoint (T#######). This is the UNGATED "Complete"
 * action, so `respectCloseGate: true` is deliberate: a task with
 * `human_approval_to_close=true` must still be refused here exactly as
 * `task_complete` refused it before — the gate's `close_gated` reason
 * reproduces that. Every ready PR linked to the task is merged first; if any
 * linked PR is not merge-ready the whole call is refused (409) and the task
 * stays untouched.
 */
export async function POST(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const result = await callTaskCloseGate(auth.sb, "merge_and_close", id, {
      respectCloseGate: true,
    });
    if (!result.ok) {
      return jsonErr(describeMergeGateBlock(result), 409);
    }
    return jsonOk({
      ok: true,
      task: result.task,
      merged: result.merged,
      already_closed: result.already_closed,
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
