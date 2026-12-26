import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { addAssetVersion } from "@/lib/marketingAssets";

/**
 * POST /cockpit/api/assets/:id/versions — multipart upload of a new version.
 * fields: file, notes?, set_current? ("false" to upload without promoting)
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return jsonErr("file required");
    const notes = form.get("notes") ? String(form.get("notes")) : undefined;
    const setCurrent = String(form.get("set_current") ?? "true") !== "false";

    const buf = Buffer.from(await file.arrayBuffer());
    const version = await addAssetVersion(auth.sb, auth.user.id, {
      assetId: id,
      bytes: buf,
      fileName: file.name || "upload.bin",
      mimeType: file.type || null,
      notes,
      setCurrent,
    });
    return jsonOk({ ok: true, version }, { status: 201 });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
