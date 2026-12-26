import { rejectApprovalCancelTasks } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

type Body = { note?: string };

/**
 * POST /cockpit/api/approvals/:id/reject-cancel — T#######.
 *
 * The "Reject" action on a `task_promote` card: cancels every linked task
 * (via `public.task_cancel`, same RPC the TaskDrawer/board Cancel button
 * uses) and only then marks the approval rejected. Distinct from the plain
 * `PATCH /cockpit/api/approvals/:id` route, which is now the card's
 * "Backlog" action — dismiss the approval, leave the linked task(s) in
 * backlog untouched (no cancel).
 *
 * Mirrors close-approve's "no partial" contract: if any linked task fails to
 * cancel, nothing is committed for the approval (it stays pending) and the
 * error is returned so the operator can see what blocked it.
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
    const result = await rejectApprovalCancelTasks(auth.sb, id, body.note);
    return jsonOk({ ok: true, id, status: "rejected", ...result });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 409);
  }
}
