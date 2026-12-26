import { getAgentHookSession } from "@/lib/cockpitAgentHookStats";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/** GET /cockpit/api/agent-sessions/:id — chytr_agent_session_get (T#######). */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!id?.trim()) return jsonErr("conversation_id required", 400);

  try {
    const data = await getAgentHookSession(auth.sb, decodeURIComponent(id));
    return jsonOk({ ok: true, data });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const missing =
      /chytr_agent_session_get/i.test(msg) &&
      (/does not exist|Could not find|PGRST202|42883/i.test(msg) ||
        /function/i.test(msg));
    return jsonErr(
      missing
        ? "chytr_agent_session_get RPC not applied yet — merge migration 20261001183000"
        : msg,
      missing ? 503 : 500,
    );
  }
}
