import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/** GET /cockpit/api/agent-ingest-overview — per-PAT counts + recent hook events (T#######). */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { data, error } = await auth.sb.rpc("chytr_agent_logs_ingest_overview", {
    p_hours: 168,
    p_owner_user_id: null,
  });
  if (error) {
    const missing = /does not exist|Could not find|PGRST202|42883/i.test(error.message);
    return jsonErr(
      missing
        ? "chytr_agent_logs_ingest_overview RPC not applied yet — merge migration 20261106170200"
        : error.message,
      missing ? 503 : 500,
    );
  }
  return jsonOk({ ok: true, data });
}
