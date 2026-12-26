import { oauthIntegrations } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";
import { sessionAccessToken } from "@/lib/api/sessionToken";

type Body = { connectionId?: string };

/** POST /cockpit/api/integrations/revoke */
export async function POST(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const body = await readJson<Body>(request);
  const connectionId = body?.connectionId?.trim();
  if (!connectionId) return jsonErr("connectionId required");
  const token = await sessionAccessToken(auth.sb);
  if (!token) return jsonErr("no session token", 401);
  try {
    await oauthIntegrations(token, {
      op: "revoke",
      connection_id: connectionId,
    });
    return jsonOk({ ok: true });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
