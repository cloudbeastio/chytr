import { moveTaskStatus, type TaskMoveStatus } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

const ALLOWED = new Set<TaskMoveStatus>(["backlog", "todo", "doing", "review"]);

/** POST /cockpit/api/tasks/:id/move — human move between backlog|todo|doing|review (T#######). */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body =
    (await readJson<{ to_status?: string; note?: string }>(request)) || {};
  const to = String(body.to_status || "").trim() as TaskMoveStatus;
  if (!ALLOWED.has(to)) {
    return jsonErr("to_status must be backlog|todo|doing|review", 400);
  }
  try {
    const task = await moveTaskStatus(auth.sb, id, to, body.note);
    return jsonOk({ ok: true, task });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 400);
  }
}
