import { requestTaskReview } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

type Body = { pr_url?: string; note?: string };

/**
 * POST /cockpit/api/tasks/:id/request-close — doing→review (requires a PR link).
 * Calls task_request_close(p_pr_url) directly, WITHOUT auto-approving the
 * resulting task_close_ack — that approval waits on the operator (approve-review below).
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body = (await readJson<Body>(request)) || {};
  if (!body.pr_url?.trim()) return jsonErr("pr_url required");
  try {
    const result = await requestTaskReview(
      auth.sb,
      id,
      body.pr_url,
      body.note?.trim() || undefined,
    );
    return jsonOk({ ok: true, ...result });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
