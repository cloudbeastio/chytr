import { updateApiTokenScopes } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";

type Ctx = { params: Promise<{ id: string }> };

type Body = { scopes?: string[] };

/** POST /cockpit/api/tokens/:id/scopes — update scopes (plaintext unchanged). */
export async function POST(request: Request, ctx: Ctx) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!id) return jsonErr("id required");
  const body = await readJson<Body>(request);
  const scopes = Array.isArray(body?.scopes)
    ? body!.scopes!.filter((s): s is string => typeof s === "string")
    : [];
  try {
    // Strip retired scopes (e.g. leads:*) so legacy tokens can still be edited.
    const result = await updateApiTokenScopes(auth.sb, id, scopes);
    return jsonOk({ ok: true, ...result });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 400);
  }
}
