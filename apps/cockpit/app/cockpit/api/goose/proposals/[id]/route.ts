// PATCH /cockpit/api/goose/proposals/[id] (T#######, design §5.3)
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { gooseRpcError, isObject, isUuid } from "@/lib/goose/server";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { id } = await params;
  if (!isUuid(id)) return jsonErr("proposal id must be a uuid");

  const body = await readJson<Record<string, unknown>>(request);
  if (body === null || !isObject(body)) return jsonErr("invalid request body");

  let title: string | null = null;
  if (body.title !== undefined) {
    if (typeof body.title !== "string") return jsonErr("title must be 3 to 200 characters");
    const trimmed = body.title.trim();
    if (trimmed.length < 3 || trimmed.length > 200) return jsonErr("title must be 3 to 200 characters");
    title = trimmed;
  }

  let description: string | null = null;
  if (body.description !== undefined) {
    if (typeof body.description !== "string") return jsonErr("description must be text of at most 8000 characters");
    if (body.description.length > 8000) return jsonErr("description must be text of at most 8000 characters");
    description = body.description;
  }

  let projectId: string | null = null;
  if (body.project_id !== undefined && body.project_id !== null) {
    if (!isUuid(body.project_id)) return jsonErr("project_id must be a uuid");
    projectId = body.project_id;
  }

  if (title === null && description === null && projectId === null) return jsonErr("nothing to change");

  const { error } = await auth.sb.rpc("goose_proposal_edit", {
    p_actor: null,
    p_id: id,
    p_title: title,
    p_description: description,
    p_project_id: projectId,
  });
  if (error) return gooseRpcError(error, "goose_proposal_edit failed");

  return jsonOk({ ok: true });
}
