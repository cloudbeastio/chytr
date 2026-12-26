import { NextResponse } from "next/server";
import { jsonErr, jsonOk, requireAdmin, requireUser } from "@/lib/api/http";
import { signedDownloadUrl } from "@/lib/filesAttach";
import { createServiceRoleClient } from "@/lib/supabase/serviceRole";
import { addAssetVersion, createAsset } from "@/lib/marketingAssets";
import {
  LOGO_MAX_BYTES,
  logoFileId,
  readOrgProfile,
  validateLogoUpload,
} from "@/lib/orgProfile";

/**
 * GET /cockpit/api/organization/logo — redirects to a short-lived signed URL
 * for the organization's logo (the linked marketing asset's current version).
 * 404 when no logo is set; the sidebar then shows the text brand.
 *
 * Every member sees the logo, not only the admin who uploaded it (T#######):
 * the logo asset id comes from the caller's own RLS read of their workspace,
 * so membership is proven first. The file row and storage object belong to
 * the uploader, so a non-owner's URL is signed server-side with the service
 * role — scoped to exactly the asset the workspace row names, ready files
 * only, raster image types only (lib/orgProfile.ts isLogoMime).
 */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const org = await readOrgProfile(auth.sb);
  if (!org?.logo_asset_id) return jsonErr("no logo", 404);
  const redirect = (url: string) =>
    NextResponse.redirect(url, {
      status: 302,
      headers: { "Cache-Control": "private, max-age=3000" },
    });
  try {
    const fileId = await logoFileId(auth.sb, org.logo_asset_id);
    if (fileId) {
      const { url } = await signedDownloadUrl(auth.sb, auth.user.id, fileId, 3600);
      return redirect(url);
    }
  } catch {
    /* not this user's file: sign it as the workspace logo below */
  }
  try {
    const svc = createServiceRoleClient();
    const fileId = await logoFileId(svc, org.logo_asset_id);
    if (!fileId) return jsonErr("no logo", 404);
    const { data: file } = await svc
      .from("files")
      .select("owner_user_id")
      .eq("id", fileId)
      .maybeSingle();
    const owner = (file as { owner_user_id?: string | null } | null)?.owner_user_id;
    if (!owner) return jsonErr("no logo", 404);
    const { url } = await signedDownloadUrl(svc, owner, fileId, 3600);
    return redirect(url);
  } catch {
    return jsonErr("no logo", 404);
  }
}

/**
 * POST /cockpit/api/organization/logo — multipart `file`. Admin only.
 * Accepts PNG, JPEG, WebP or GIF up to 2 MB (checked on the declared type
 * AND the file's own bytes; SVG is refused). Saves it as a new marketing
 * asset (kind logo) and links it as the organization logo.
 */
export async function POST(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const org = await readOrgProfile(auth.sb);
  if (!org) return jsonErr("organization not found", 404);

  const declaredLen = Number(request.headers.get("content-length") ?? 0);
  if (declaredLen > LOGO_MAX_BYTES + 64 * 1024)
    return jsonErr("logo too large (2 MB max)", 413);

  let file: FormDataEntryValue | null;
  try {
    file = (await request.formData()).get("file");
  } catch {
    return jsonErr("multipart form with a file is required");
  }
  if (!(file instanceof File)) return jsonErr("file required");
  if (file.size > LOGO_MAX_BYTES) return jsonErr("logo too large (2 MB max)", 413);

  const bytes = Buffer.from(await file.arrayBuffer());
  const check = validateLogoUpload({
    size: bytes.byteLength,
    declaredMime: file.type,
    head: bytes.subarray(0, 16),
  });
  if (!check.ok) return jsonErr(check.error, 415);

  try {
    const asset = await createAsset(auth.sb, auth.user.id, {
      title: `${org.name ?? "Organization"} logo`,
      kind: "logo",
    });
    await addAssetVersion(auth.sb, auth.user.id, {
      assetId: asset.id,
      bytes,
      fileName: file.name || `logo.${check.mime.split("/")[1]}`,
      mimeType: check.mime,
      setCurrent: true,
    });
    const { error } = await auth.sb
      .from("workspaces")
      .update({ logo_asset_id: asset.id })
      .eq("id", org.id);
    if (error) return jsonErr(error.message, 500);
    const updated = await readOrgProfile(auth.sb);
    return jsonOk(
      { ok: true, organization: updated, asset: { id: asset.id, title: asset.title, kind: asset.kind } },
      { status: 201 },
    );
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
