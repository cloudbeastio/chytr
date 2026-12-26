import { isDashApprovalStatus } from "@/lib/approvalDashStatus";
import { listApprovalsForDashStatus, listPendingApprovals } from "@/lib/cbmain";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/** GET /cockpit/api/approvals — pending queue. ?status=approved|backlog|rejected|open for the dash chart. */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const status = new URL(request.url).searchParams.get("status");
  try {
    const approvals =
      isDashApprovalStatus(status) && status !== "open"
        ? await listApprovalsForDashStatus(auth.sb, status)
        : await listPendingApprovals(auth.sb);
    return jsonOk({ ok: true, approvals });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
