import { listProviderConnections } from "@/lib/cbmain";
import { jsonErr, jsonOk, requireAdmin } from "@/lib/api/http";

/** GET /cockpit/api/integrations — active provider connections. */
export async function GET() {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  try {
    const connections = await listProviderConnections(auth.sb);
    return jsonOk({ ok: true, connections });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
