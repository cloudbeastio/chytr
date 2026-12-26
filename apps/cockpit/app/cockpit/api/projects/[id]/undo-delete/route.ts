import { jsonErr, jsonOk, requireAdmin } from "@/lib/api/http";
import type { ProjectUndoReceipt } from "@/lib/projectCleanup";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /cockpit/api/projects/[id]/undo-delete — reverse a soft delete.
 *
 * This is not a follow-up feature; it is half of the delete feature. D24's
 * whole justification for a soft delete is *"the cull is undoable while he is
 * learning it"*, and a soft delete the operator cannot see or reverse from the drawer is
 * not soft — it is a hidden hard delete with extra steps.
 *
 * `public.project_delete_undo(p_project_id, p_actor)` restores the status
 * recorded on the open `project_delete_log` row — the RECORDED prior status,
 * not a hardcoded 'active'. That distinction is load-bearing: a `completed`
 * project resurrected as `active` would come back as live work (PR #477's D4
 * assertion covers exactly this trap), and one whose status was null comes back
 * null.
 *
 * It refuses (`ok:false`, `reason: not_soft_deleted`) when there is no open log
 * row — a project that is merely `status = 'cancelled'` was cancelled for real,
 * and undo deliberately will not "restore" it. That refusal is returned
 * verbatim at HTTP 200; a raise is forwarded verbatim at 500.
 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!id?.trim()) return jsonErr("id required", 400);
  const projectId = id.trim();
  if (!UUID_RE.test(projectId)) return jsonErr("id must be a uuid", 400);

  const actor = `cockpit:${auth.user.email || auth.user.id}`;

  try {
    const { data, error } = await auth.sb.rpc("project_delete_undo", {
      p_project_id: projectId,
      p_actor: actor,
    });
    if (error) return jsonErr(error.message, 500);

    const receipt = (data ?? null) as ProjectUndoReceipt | null;
    if (!receipt) return jsonErr("project_delete_undo returned no receipt", 500);
    return jsonOk({ ok: receipt.ok === true, receipt });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
