import { getEnrichedQueue } from "@/lib/cbmainOps";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/** GET /cockpit/api/queue — enriched ops queue (binds + recent ticks). */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const queue = await getEnrichedQueue(auth.sb);
    return jsonOk({ ok: true, queue });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
