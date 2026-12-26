import { taskReviewVerdict } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

type Body = { verdict?: string; note?: string };

/**
 * POST /cockpit/api/tasks/:id/review-verdict (T#######; T#######) — QA/review stage verdict.
 * QA runs BEFORE review. pass: qa→review (reviewer set) / last gate stays put and mints the close card.
 * bounce: →todo (T#######; stamps metadata.bounce); requires a note (becomes a task comment + Bus ping to the assignee).
 * The RPC enforces that the actor is the stage's QA runtime/reviewer (or admin/owner).
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body = (await readJson<Body>(request)) || {};
  const verdict = String(body.verdict || "").trim();
  if (verdict !== "pass" && verdict !== "bounce") {
    return jsonErr("verdict must be pass|bounce", 400);
  }
  const note = body.note?.trim() || undefined;
  if (verdict === "bounce" && !note) {
    return jsonErr("note required to bounce", 400);
  }
  try {
    const result = await taskReviewVerdict(auth.sb, id, verdict, note);
    if (!result?.ok) {
      return jsonErr(result?.error || "verdict rejected", 409);
    }
    return jsonOk({ ...result, ok: true });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
