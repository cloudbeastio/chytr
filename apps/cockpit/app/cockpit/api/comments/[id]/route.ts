import { getCommentById, setCommentStatus } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

type Body = { status?: "acknowledged" | "applied" | "dismissed" };

/** GET /cockpit/api/comments/:id — single comment (the OpsRecordDrawer
 * `CommentBody`, T#######). */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const comment = await getCommentById(auth.sb, id);
    if (!comment) return jsonErr("not found", 404);
    return jsonOk({ ok: true, comment });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

/** PATCH /cockpit/api/comments/:id — set comment status. */
export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body = await readJson<Body>(request);
  if (
    !body?.status ||
    !["acknowledged", "applied", "dismissed"].includes(body.status)
  ) {
    return jsonErr("status must be acknowledged|applied|dismissed");
  }
  try {
    const comment = await setCommentStatus(auth.sb, id, body.status);
    return jsonOk({ ok: true, comment });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
