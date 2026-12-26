import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";
import type { ProjectDeleteReceipt } from "@/lib/projectCleanup";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /cockpit/api/projects/[id]/delete — the SOFT delete (D24).
 *
 * A thin caller of `public.project_delete(p_project_id, p_actor, p_reason)`.
 * Everything that decides anything is in the RPC:
 *
 *   - **The eligibility gate is the RPC's, not this route's.** It counts the
 *     `blocks_delete` registry rows and refuses unless every one is zero (D20).
 *     This route never pre-judges eligibility and never hides the button behind
 *     a client-side guess — a stale client count would then be the thing
 *     deciding, and it would be wrong the moment anything else wrote a child.
 *   - **A refusal is an answer, not a failure.** `ok:false` comes back with
 *     `reason` (`has_children` / `child_count_unavailable` /
 *     `already_soft_deleted`) AND the per-table `child_counts`. It is returned
 *     to the client verbatim at HTTP 200 so the UI can render those counts
 *     rather than a generic "cannot delete".
 *   - **A raise is a raise.** A null id, a blank actor or a missing project
 *     raises in the RPC; the message is forwarded verbatim at HTTP 500. Never
 *     swallowed into "something went wrong".
 *
 * The delete is a status flip to `cancelled` plus an open `project_delete_log`
 * row. It is undone by POST …/undo-delete, which restores the RECORDED prior
 * status — see that route.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!id?.trim()) return jsonErr("id required", 400);
  const projectId = id.trim();
  if (!UUID_RE.test(projectId)) return jsonErr("id must be a uuid", 400);

  const body = (await readJson<{ reason?: unknown }>(request)) || {};
  const reason =
    typeof body.reason === "string" && body.reason.trim()
      ? body.reason.trim()
      : null;

  // `p_actor` is required by the RPC and lands in project_delete_log.deleted_by.
  const actor = `cockpit:${auth.user.email || auth.user.id}`;

  try {
    const { data, error } = await auth.sb.rpc("project_delete", {
      p_project_id: projectId,
      p_actor: actor,
      p_reason: reason,
    });
    // Verbatim. The RPC's raises name exactly what went wrong; a paraphrase
    // here would cost the next reader the diagnosis.
    if (error) return jsonErr(error.message, 500);

    const receipt = (data ?? null) as ProjectDeleteReceipt | null;
    if (!receipt) return jsonErr("project_delete returned no receipt", 500);
    return jsonOk({ ok: receipt.ok === true, receipt });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
