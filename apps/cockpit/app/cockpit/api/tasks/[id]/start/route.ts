import { startTask } from "@/lib/cbmain";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/** POST /cockpit/api/tasks/:id/start — todo→doing. */
export async function POST(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const task = await startTask(auth.sb, id);
    return jsonOk({ ok: true, task });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
