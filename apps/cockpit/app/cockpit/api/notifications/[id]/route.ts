import { resolveNotification } from "@/lib/cbmainOps";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

type Body = { status?: "read" | "dismissed" };

/** PATCH /cockpit/api/notifications/:id — mark read | dismissed. */
export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body = await readJson<Body>(request);
  if (!body?.status || !["read", "dismissed"].includes(body.status)) {
    return jsonErr("status must be read|dismissed");
  }
  try {
    await resolveNotification(auth.sb, id, body.status);
    return jsonOk({ ok: true, id, status: body.status });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
