import { sessionAccessToken } from "@/lib/api/sessionToken";
import { heartbeatBootstrap, heartbeatRunNow } from "@/lib/cbmainOps";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

type Body = { action?: "bootstrap" | "run_now" };

/** POST /cockpit/api/queue/heartbeat — bootstrap cron or run_now tick. */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<Body>(request);
  const action = body?.action;
  if (action !== "bootstrap" && action !== "run_now") {
    return jsonErr("action must be bootstrap|run_now");
  }
  try {
    if (action === "bootstrap") {
      const result = await heartbeatBootstrap(auth.sb);
      return jsonOk({ ok: true, action, result });
    }
    const token = await sessionAccessToken(auth.sb);
    if (!token) return jsonErr("session token missing", 401);
    const result = await heartbeatRunNow(token);
    return jsonOk({ ok: true, action, result });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
