import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { signedDownloadUrl } from "@/lib/filesAttach";

/** GET /cockpit/api/files/:id/url?ttl= — short-lived signed download URL. */
export async function GET(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const ttl = Number(new URL(request.url).searchParams.get("ttl") || 3600);
  try {
    const signed = await signedDownloadUrl(auth.sb, auth.user.id, id, ttl);
    return jsonOk({ ok: true, ...signed });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
