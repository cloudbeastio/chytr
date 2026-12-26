import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { domainCodeExists } from "@/lib/domains";
import {
  CONVERT_FINAL_STATUSES,
  CONVERT_FINAL_STATUS_DEFAULT,
  CONVERT_PRIORITY_DEFAULT,
  CONVERT_PRIORITY_MAX,
  CONVERT_PRIORITY_MIN,
  type ProjectConvertReceipt,
} from "@/lib/projectCleanup";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /cockpit/api/projects/[id]/convert — convert a project into ONE task
 * filed under a target project.
 *
 * A thin caller of `public.project_convert_to_task(p_project_id,
 * p_target_project_id, p_actor, p_priority, p_domain)`.
 *
 * **The target project is required and must be an existing, live project.**
 * There is no "convert to a floating task" — the RPC re-homes the source's
 * children onto the target, because nothing in the graph can be parented to a
 * task (`entity_notes.entity_table` is CHECK-constrained to
 * contacts|accounts|deals|projects; the link tables FK `projects(id)`).
 *
 * **Its three refusals RAISE rather than returning ok:false** — same project,
 * missing target, soft-deleted target — so they arrive here as an error string,
 * not as a receipt. Each is forwarded VERBATIM at HTTP 400/500 so the UI states
 * which one fired, e.g.
 *
 *   project_convert_to_task: target project <id> is soft-deleted
 *   (project_delete_log <id>) — undo it or pick another target
 *
 * This route deliberately does NOT pre-check those three itself. Re-deriving a
 * refusal client-side is how the two enumerations drift apart; the only local
 * validation is shape (uuid, priority range, domain vocabulary), so a
 * malformed request fails as a readable 400 instead of a raw Postgres error.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!id?.trim()) return jsonErr("id required", 400);
  const projectId = id.trim();
  if (!UUID_RE.test(projectId)) return jsonErr("id must be a uuid", 400);

  const body =
    (await readJson<{
      target_project_id?: unknown;
      priority?: unknown;
      domain?: unknown;
      final_status?: unknown;
    }>(request)) || {};

  const target = String(body.target_project_id ?? "").trim();
  if (!target) {
    return jsonErr(
      "target_project_id is required — a conversion files the task under an existing project, and re-homes the source's children onto it",
      400,
    );
  }
  if (!UUID_RE.test(target)) {
    return jsonErr("target_project_id must be a uuid", 400);
  }

  let priority = CONVERT_PRIORITY_DEFAULT;
  if (body.priority !== undefined && body.priority !== null && body.priority !== "") {
    priority = Number.parseInt(String(body.priority), 10);
    if (
      !Number.isFinite(priority) ||
      priority < CONVERT_PRIORITY_MIN ||
      priority > CONVERT_PRIORITY_MAX
    ) {
      return jsonErr(
        `priority must be an integer within [${CONVERT_PRIORITY_MIN},${CONVERT_PRIORITY_MAX}]`,
        400,
      );
    }
  }

  let domain: string | null = null;
  if (body.domain !== undefined && body.domain !== null && body.domain !== "") {
    domain = String(body.domain).trim();
    const chk = await domainCodeExists(auth.sb, domain);
    if (!chk.ok) {
      return jsonErr(
        `domain must be one of ${chk.codes.join(", ")} (domains catalog)`,
        400,
      );
    }
  }

  // The source project's resulting status (the operator, 2026-08-10). Defaults to
  // `cancelled` — byte-for-byte the pre-existing behaviour — so an older client
  // that omits it is unaffected.
  let finalStatus: string = CONVERT_FINAL_STATUS_DEFAULT;
  if (
    body.final_status !== undefined &&
    body.final_status !== null &&
    body.final_status !== ""
  ) {
    finalStatus = String(body.final_status).trim().toLowerCase();
    if (!(CONVERT_FINAL_STATUSES as readonly string[]).includes(finalStatus)) {
      return jsonErr(
        `final_status must be one of ${CONVERT_FINAL_STATUSES.join(", ")} (projects_status_check)`,
        400,
      );
    }
  }

  const actor = `cockpit:${auth.user.email || auth.user.id}`;

  try {
    // `_v2` wraps the original in one transaction and adds only the resulting
    // status; the reparent / provenance / zero-child gate are the same code.
    const { data, error } = await auth.sb.rpc("project_convert_to_task_v2", {
      p_project_id: projectId,
      p_target_project_id: target,
      p_actor: actor,
      p_priority: priority,
      p_domain: domain,
      p_final_status: finalStatus,
    });
    if (error) {
      // The RPC's own refusal text, unedited — it names which of the three
      // fired and, for the soft-deleted-target case, the log row to undo.
      return jsonErr(error.message, 400);
    }

    const receipt = (data ?? null) as ProjectConvertReceipt | null;
    if (!receipt) return jsonErr("project_convert_to_task returned no receipt", 500);
    return jsonOk({ ok: receipt.ok === true, receipt });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
