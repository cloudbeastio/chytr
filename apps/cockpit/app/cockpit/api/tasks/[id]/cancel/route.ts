import { cancelTask } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

type Body = { reason?: string };

/**
 * POST /cockpit/api/tasks/:id/cancel — direct, ungated close to `cancelled`
 * from any of backlog|todo|doing|review|stuck (T#######). Never a bare
 * status PATCH — always the real task_cancel RPC.
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body = (await readJson<Body>(request)) || {};
  try {
    const task = await cancelTask(auth.sb, id, body.reason);
    return jsonOk({ ok: true, task });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
