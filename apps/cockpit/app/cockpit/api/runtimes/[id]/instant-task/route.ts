import { createInstantTask } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

type Body = { title?: string; description?: string };

/** POST /cockpit/api/runtimes/:id/instant-task — the operator mint todo on the agent desk. */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!id?.trim()) return jsonErr("id required", 400);
  const body = (await readJson<Body>(request)) || {};
  const title = body.title?.trim() || "";
  if (!title) return jsonErr("title required");
  try {
    const task = await createInstantTask(auth.sb, {
      runtimeId: id.trim(),
      title,
      description: body.description?.trim() || undefined,
    });
    return jsonOk({ ok: true, task }, { status: 201 });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
