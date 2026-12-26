import { resumeTask } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

type Body = { note?: string };

/** POST /cockpit/api/tasks/:id/resume — stuck→todo (dependency-aware). */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body = (await readJson<Body>(request)) || {};
  try {
    const result = await resumeTask(auth.sb, id, body.note?.trim() || undefined);
    const { data: task } = await auth.sb
      .from("tasks")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    return jsonOk({ ok: true, task, ...result });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
