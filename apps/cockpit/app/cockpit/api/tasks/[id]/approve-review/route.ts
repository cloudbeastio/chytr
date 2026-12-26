import { approveTaskReview } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

type Body = { note?: string };

/**
 * POST /cockpit/api/tasks/:id/approve-review — review→done. Approves the
 * task_close_ack approval task_request_close already minted (reuses the
 * existing approvals_task_action_apply trigger — never a new approval type).
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body = (await readJson<Body>(request)) || {};
  try {
    const result = await approveTaskReview(auth.sb, id, body.note?.trim() || undefined);
    return jsonOk({ ok: true, ...result });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
