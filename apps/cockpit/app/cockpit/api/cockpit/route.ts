import { getCockpitData } from "@/lib/cbmain";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/** GET /cockpit/api/cockpit — full cockpit_data aggregate (Edge parity). */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const data = await getCockpitData(auth.sb);
    return jsonOk({ ok: true, data });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
