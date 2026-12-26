import { listApprovalsByDesk } from "@/lib/approvalsByDesk";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/**
 * GET /cockpit/api/approvals/by-desk?include=open|all&project_id=<uuid>&waiting=include
 * Approvals grouped by the desk of each approval's backing task (T#######).
 * Session client → RLS applies; no service-role path.
 */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const projectId = url.searchParams.get("project_id");
  if (projectId && !/^[0-9a-f-]{36}$/i.test(projectId)) {
    return jsonErr("project_id must be a uuid", 400);
  }
  try {
    const desks = await listApprovalsByDesk(auth.sb, {
      includeResolved: url.searchParams.get("include") === "all",
      projectId,
      includeWaiting: url.searchParams.get("waiting") === "include",
    });
    return jsonOk({ ok: true, desks });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
