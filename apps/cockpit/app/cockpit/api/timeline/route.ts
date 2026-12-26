import { getTimeline } from "@/lib/cbmainOps";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/** GET /cockpit/api/timeline — upcoming briefs + past meetings. */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const data = await getTimeline(auth.sb);
    return jsonOk({ ok: true, ...data });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
