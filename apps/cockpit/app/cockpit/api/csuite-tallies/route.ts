import { getCsuiteTallies } from "@/lib/cockpitCsuiteTallies";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/** GET /cockpit/api/csuite-tallies — csuite_task_tallies aggregate (T#######). */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  try {
    const data = await getCsuiteTallies(auth.sb);
    return jsonOk({ ok: true, data });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const missing =
      /csuite_task_tallies/i.test(msg) &&
      (/does not exist|Could not find|PGRST202|42883/i.test(msg) ||
        /function/i.test(msg));
    return jsonErr(
      missing
        ? "csuite_task_tallies RPC not applied yet — merge migration 20260926144500"
        : msg,
      missing ? 503 : 500,
    );
  }
}
