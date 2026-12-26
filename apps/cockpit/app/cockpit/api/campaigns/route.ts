import { getCockpitData } from "@/lib/cbmain";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import {
  MIRROR_SEARCH_LIMIT,
  parseSearchQ,
  searchCampaignsForMirror,
} from "@/lib/mirrorListSearch";

/**
 * GET /cockpit/api/campaigns — campaigns slice.
 *
 * Default: `cockpit_data` campaigns (capped at 50).
 * `?q=` — DB-direct campaign name/slug search that bypasses that cache.
 */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const q = parseSearchQ(new URL(request.url));
    if (q) {
      const campaigns = await searchCampaignsForMirror(auth.sb, q);
      return jsonOk({
        ok: true,
        campaigns,
        total: campaigns.length,
        returned: campaigns.length,
        limit: MIRROR_SEARCH_LIMIT,
        q,
        search: true,
      });
    }
    const data = await getCockpitData(auth.sb);
    return jsonOk({
      ok: true,
      campaigns: data.campaigns?.campaigns ?? [],
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
