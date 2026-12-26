import {
  ApprovalOptionRequiredError,
  ApprovalWaitingError,
  getApprovalById,
  resolveApproval,
} from "@/lib/cbmain";
import { jsonErr, jsonOk, jsonWaiting, readJson, requireUser } from "@/lib/api/http";

type Body = {
  status?: "approved" | "rejected";
  note?: string;
  /** T#######: approve despite unmet predecessors (recorded in decision_notes). */
  approve_anyway?: boolean;
};

/** GET /cockpit/api/approvals/:id — single approval, any status (the
 * OpsRecordDrawer `ApprovalBody`, T#######). `listPendingApprovals` only ever
 * returns `status=pending`, which a deep link to an already-decided approval
 * would silently miss. */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const approval = await getApprovalById(auth.sb, id);
    if (!approval) return jsonErr("not found", 404);
    return jsonOk({ ok: true, approval });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

/** PATCH /cockpit/api/approvals/:id — resolve approval.
 *
 * T#######: 422 for status=approved on a `cockpit_question` that carries
 * options unless `note` starts with `selected: <option>` (reject unaffected). */
export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body = await readJson<Body>(request);
  if (!body?.status || !["approved", "rejected"].includes(body.status)) {
    return jsonErr("status must be approved|rejected");
  }
  try {
    const updated = await resolveApproval(auth.sb, id, body.status, body.note, {
      override: body.approve_anyway === true,
    });
    return jsonOk({ ok: true, id, status: body.status, updated });
  } catch (e) {
    if (e instanceof ApprovalWaitingError) {
      return jsonWaiting(e.message, e.waitingOn);
    }
    if (e instanceof ApprovalOptionRequiredError) {
      // T#######: an option question card approved without a pick.
      return jsonErr(e.message, 422);
    }
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
