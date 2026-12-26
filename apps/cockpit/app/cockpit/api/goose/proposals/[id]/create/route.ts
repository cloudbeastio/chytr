// POST /cockpit/api/goose/proposals/[id]/create (T#######, design §5.3)
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { dueInBusinessDays, gooseRpcError, isObject, isUuid } from "@/lib/goose/server";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  // 1 – validate proposal id
  if (!isUuid(id)) return jsonErr("proposal id must be a uuid");

  // 2 – read & validate optional edit body
  const raw = await readJson<unknown>(request);
  const body = isObject(raw) ? raw : {};

  let title: string | null = null;
  let description: string | null = null;
  let projectId: string | null = null;
  let hasEdit = false;

  if (body.title !== undefined) {
    hasEdit = true;
    if (typeof body.title !== "string") return jsonErr("title must be a string");
    const trimmed = body.title.trim();
    if (trimmed.length < 3 || trimmed.length > 200) return jsonErr("title must be 3–200 characters");
    title = trimmed;
  }

  if (body.description !== undefined) {
    hasEdit = true;
    if (typeof body.description !== "string") return jsonErr("description must be a string");
    if (body.description.length > 8000) return jsonErr("description must be at most 8000 characters");
    description = body.description;
  }

  if (body.project_id !== undefined) {
    hasEdit = true;
    if (body.project_id === null) {
      projectId = null;
    } else if (typeof body.project_id === "string" && isUuid(body.project_id)) {
      projectId = body.project_id;
    } else {
      return jsonErr("project_id must be a uuid or null");
    }
  }

  if (hasEdit) {
    const { error: editError } = await auth.sb.rpc("goose_proposal_edit", {
      p_actor: null,
      p_id: id,
      p_title: title,
      p_description: description,
      p_project_id: projectId,
    });
    if (editError) return gooseRpcError(editError, "goose_proposal_edit failed");
  }

  const due = dueInBusinessDays(5);

  // One transaction in SQL (review finding 1): lock the proposal, validate links, create the
  // backlog task, set the due date, mark the proposal. A second click waits on the lock and
  // gets a 409 with the first click's task. See goose_proposal_create_task.
  const { data, error } = await auth.sb.rpc("goose_proposal_create_task", {
    p_actor: null,
    p_id: id,
    p_due: due,
  });
  if (error) return gooseRpcError(error, "goose_proposal_create_task failed");
  if (!isObject(data)) return jsonErr("goose_proposal_create_task returned nothing", 500);

  if (data.ok !== true) {
    if (isObject(data.task) && typeof data.task.id === "string") {
      return Response.json(
        { ok: false, error: "proposal already decided", task: { id: data.task.id, short_id: String(data.task.short_id ?? "") } },
        { status: 409 },
      );
    }
    return jsonErr("proposal already decided", 409);
  }

  if (!isObject(data.task) || typeof data.task.id !== "string") {
    return jsonErr("goose_proposal_create_task returned no task", 500);
  }

  const taskId = data.task.id;
  const shortId = String(data.task.short_id ?? "");
  const linksDropped = typeof data.links_dropped === "number" ? data.links_dropped : 0;

  return jsonOk({ ok: true, task: { id: taskId, short_id: shortId }, links_dropped: linksDropped });
}
