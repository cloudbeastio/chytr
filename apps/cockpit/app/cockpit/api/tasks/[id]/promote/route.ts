import { promoteTasksAsJoe } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

type Body = { domain?: string; note?: string };

/** POST /cockpit/api/tasks/:id/promote — the operator promote backlog→todo (approval+resolve). */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body = (await readJson<Body>(request)) || {};
  try {
    const result = await promoteTasksAsJoe(
      auth.sb,
      [id],
      body.domain || "shared",
      body.note,
    );
    return jsonOk({ ok: true, ...result });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
