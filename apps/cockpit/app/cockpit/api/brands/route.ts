import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { listBrands } from "@/lib/marketingAssets";

/** GET /cockpit/api/brands — brand lookup for the Assets filter + drawer picker. */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const brands = await listBrands(auth.sb);
    return jsonOk({ ok: true, brands, count: brands.length });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
