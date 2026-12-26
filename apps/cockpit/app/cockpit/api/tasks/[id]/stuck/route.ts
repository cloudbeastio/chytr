import { markStuck } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

type Body = { reason?: string };

/** POST /cockpit/api/tasks/:id/stuck */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body = (await readJson<Body>(request)) || {};
  try {
    const task = await markStuck(
      auth.sb,
      id,
      body.reason?.trim() || "stuck",
    );
    return jsonOk({ ok: true, task });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
