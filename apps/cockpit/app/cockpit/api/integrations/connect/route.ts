import { oauthIntegrations } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";
import { sessionAccessToken } from "@/lib/api/sessionToken";
import { isSecureRequest, isWellFormedNonce, nonceCookieHeader } from "@/lib/oauthNonceCookie";

type Body = {
  provider?: string;
  label?: string;
  returnTo?: string;
};

/**
 * POST /cockpit/api/integrations/connect → { authorize_url }
 *
 * M8 (T#######): also sets the edge-minted single-use state nonce as an HttpOnly cookie
 * scoped to /cockpit/api/integrations/callback, binding the OAuth round-trip to THIS
 * browser. No nonce from the edge fn → fail closed (no authorize_url).
 */
export async function POST(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const body = await readJson<Body>(request);
  const provider = (body?.provider || "").toLowerCase();
  if (provider !== "google" && provider !== "x" && provider !== "github") {
    return jsonErr("provider must be google, x, or github");
  }
  const token = await sessionAccessToken(auth.sb);
  if (!token) return jsonErr("no session token", 401);

  const origin = request.headers.get("origin") || request.headers.get("x-forwarded-host");
  const proto = request.headers.get("x-forwarded-proto") || "https";
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
  const defaultReturn =
    body?.returnTo ||
    (host ? `${proto}://${host}/settings/integrations` : undefined);

  try {
    const res = await oauthIntegrations(token, {
      op: "start",
      provider,
      label: body?.label?.trim() || undefined,
      return_to: defaultReturn,
      // keep origin for allowlist debugging
      return_origin: origin || undefined,
    });
    const authorizeUrl = res.authorize_url;
    if (typeof authorizeUrl !== "string" || !authorizeUrl) {
      return jsonErr("no authorize_url from oauth-integrations", 502);
    }
    if (!isWellFormedNonce(res.state_nonce)) {
      return jsonErr("no state nonce from oauth-integrations", 502);
    }
    const secure = isSecureRequest(request.url, request.headers.get("x-forwarded-proto"));
    const out = jsonOk({ ok: true, authorize_url: authorizeUrl });
    out.headers.append("Set-Cookie", nonceCookieHeader(res.state_nonce, secure));
    return out;
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
