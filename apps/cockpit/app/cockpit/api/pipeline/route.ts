import { getCockpitData } from "@/lib/cbmain";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/** GET /cockpit/api/pipeline — campaign members, CRM prospects, SDR intake. */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const data = await getCockpitData(auth.sb);
    const pipeline = data.pipeline;
    return jsonOk({
      ok: true,
      members: pipeline?.members ?? [],
      prospects: pipeline?.prospects ?? [],
      intake: pipeline?.intake ?? [],
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
