import { revokeApiToken } from "@/lib/cbmain";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

type Ctx = { params: Promise<{ id: string }> };

/** POST /cockpit/api/tokens/:id/revoke */
export async function POST(_request: Request, ctx: Ctx) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!id) return jsonErr("id required");
  try {
    await revokeApiToken(auth.sb, id);
    return jsonOk({ ok: true });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 400);
  }
}
