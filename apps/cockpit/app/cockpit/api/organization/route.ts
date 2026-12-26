import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";
import { listAssets } from "@/lib/marketingAssets";
import { orgPatchFrom, readOrgProfile } from "@/lib/orgProfile";

/** GET /cockpit/api/organization — the company profile plus the marketing
 * assets that can be its logo (kind logo or image). Admin only. */
export async function GET() {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const org = await readOrgProfile(auth.sb);
  if (!org) return jsonErr("organization not found", 404);
  try {
    const assets = await listAssets(auth.sb, auth.user.id, {});
    const logoOptions = assets
      .filter((a) => a.kind === "logo" || a.kind === "image")
      .map((a) => ({ id: a.id, title: a.title, kind: a.kind }));
    return jsonOk({ ok: true, organization: org, logo_options: logoOptions });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

/** PATCH /cockpit/api/organization — { name?, legal_name?, website?, phone?,
 * email?, address_line1?, address_line2?, city?, region?, postal_code?,
 * country?, logo_asset_id? }. Admin only; RLS enforces the same. */
export async function PATCH(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const org = await readOrgProfile(auth.sb);
  if (!org) return jsonErr("organization not found", 404);
  const parsed = orgPatchFrom(await readJson<unknown>(request));
  if (!parsed.ok) return jsonErr(parsed.error, 400);
  const { error } = await auth.sb
    .from("workspaces")
    .update(parsed.patch)
    .eq("id", org.id);
  if (error) return jsonErr(error.message, 500);
  const updated = await readOrgProfile(auth.sb);
  return jsonOk({ ok: true, organization: updated });
}
