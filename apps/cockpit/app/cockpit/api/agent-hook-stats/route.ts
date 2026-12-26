import {
  getAgentHookStats,
  type HookStatsHours,
} from "@/lib/cockpitAgentHookStats";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/** GET /cockpit/api/agent-hook-stats?hours=24|168|720 — chytr_agent_logs_tool_stats (T#######). */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const raw = new URL(request.url).searchParams.get("hours");
  const hours: HookStatsHours =
    raw === "24" || raw === "720" ? Number(raw) as HookStatsHours : 168;

  try {
    const data = await getAgentHookStats(auth.sb, hours);
    return jsonOk({ ok: true, data });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const missing =
      /chytr_agent_logs_tool_stats/i.test(msg) &&
      (/does not exist|Could not find|PGRST202|42883/i.test(msg) ||
        /function/i.test(msg));
    return jsonErr(
      missing
        ? "chytr_agent_logs_tool_stats RPC not applied yet — merge migration 20261001183000"
        : msg,
      missing ? 503 : 500,
    );
  }
}
