import { getCockpitData } from "@/lib/cbmain";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { enrichTerritoryParents } from "@/lib/enrichTerritoryParents";

/** GET /cockpit/api/territories — territory coverage slices. */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const data = await getCockpitData(auth.sb);
    const items = await enrichTerritoryParents(
      auth.sb,
      data.territories?.items ?? [],
    );
    return jsonOk({ ok: true, items });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
