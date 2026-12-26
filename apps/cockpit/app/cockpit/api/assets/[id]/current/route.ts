import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { setCurrentVersion } from "@/lib/marketingAssets";

/** POST /cockpit/api/assets/:id/current — { version: number } — rollback/promote. */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const body = (await request.json().catch(() => null)) as { version?: number } | null;
    const version = Number(body?.version);
    if (!Number.isFinite(version) || version < 1) return jsonErr("version (positive integer) is required");
    const result = await setCurrentVersion(auth.sb, auth.user.id, id, version);
    return jsonOk({ ok: true, ...result });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
