import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { createAsset, listAssets } from "@/lib/marketingAssets";

/** GET /cockpit/api/assets?kind=&domain=&brand_id=&campaign_id=&project_id= */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  try {
    const assets = await listAssets(auth.sb, auth.user.id, {
      kind: url.searchParams.get("kind") || undefined,
      domain: url.searchParams.get("domain") || undefined,
      brandId: url.searchParams.get("brand_id") || undefined,
      campaignId: url.searchParams.get("campaign_id") || undefined,
      projectId: url.searchParams.get("project_id") || undefined,
    });
    return jsonOk({ ok: true, assets, count: assets.length });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

/** POST /cockpit/api/assets — { title, kind?, domain?, campaign_id?, project_id?, notes? } */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const body = (await request.json().catch(() => null)) as {
      title?: string;
      kind?: string;
      domain?: string;
      campaign_id?: string;
      project_id?: string;
      notes?: string;
      brand_id?: string;
    } | null;
    if (!body?.title) return jsonErr("title is required");
    const asset = await createAsset(auth.sb, auth.user.id, {
      title: body.title,
      kind: body.kind,
      domain: body.domain,
      campaignId: body.campaign_id,
      projectId: body.project_id,
      notes: body.notes,
      brandId: body.brand_id,
    });
    return jsonOk({ ok: true, asset }, { status: 201 });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
