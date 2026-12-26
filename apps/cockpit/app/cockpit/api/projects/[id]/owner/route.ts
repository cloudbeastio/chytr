import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /cockpit/api/projects/:id/owner — admin-only desk owner reassignment
 * (W1 R1 / DoD-W1-API-012). Calls `project_set_owner`; never goes through
 * PROJECT_EDITABLE_FIELDS / PATCH (ownership is may_schedule authority).
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { id } = await params;
  if (!id?.trim() || !UUID_RE.test(id.trim())) {
    return jsonErr("id must be a uuid", 400);
  }

  const body = (await readJson<{ owner_user_id?: unknown }>(request)) || {};
  const raw = body.owner_user_id;
  if (raw === null || raw === undefined || raw === "") {
    return jsonErr("owner_user_id is required (projects.owner_user_id is NOT NULL)", 400);
  }
  const owner = String(raw).trim();
  if (!UUID_RE.test(owner)) {
    return jsonErr("owner_user_id must be a uuid", 400);
  }

  try {
    const { data, error } = await auth.sb.rpc("project_set_owner", {
      p_project_id: id.trim(),
      p_owner_user_id: owner,
    });
    if (error) {
      const msg = error.message || String(error);
      if (/admin only/i.test(msg)) return jsonErr(msg, 403);
      return jsonErr(msg, 400);
    }
    return jsonOk({ ok: true, ...(data as object) });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/admin only/i.test(msg)) return jsonErr(msg, 403);
    return jsonErr(msg, 500);
  }
}
