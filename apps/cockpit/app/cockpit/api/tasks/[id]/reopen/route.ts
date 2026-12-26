import { reopenTask, type TaskReopenStatus } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

const ALLOWED = new Set<TaskReopenStatus>([
  "backlog",
  "todo",
  "doing",
  "review",
  "stuck",
]);

/** POST /cockpit/api/tasks/:id/reopen — done → any earlier stage. */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body =
    (await readJson<{ to_status?: string; note?: string }>(request)) || {};
  const to = String(body.to_status || "").trim() as TaskReopenStatus;
  if (!ALLOWED.has(to)) {
    return jsonErr(
      "to_status must be backlog|todo|doing|review|stuck",
      400,
    );
  }
  try {
    const task = await reopenTask(auth.sb, id, to, body.note);
    return jsonOk({ ok: true, task });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 400);
  }
}
