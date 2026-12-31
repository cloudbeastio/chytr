import { oauthIntegrations } from "@/lib/cbmain";
import { requireAdmin } from "@/lib/api/http";
import { sessionAccessToken } from "@/lib/api/sessionToken";
import { clearNonceCookieHeader, isSecureRequest, readNonceCookie } from "@/lib/oauthNonceCookie";

/**
 * GET /cockpit/api/integrations/callback?state=…&code=… (or &error=…)
 *
 * M8 (T#######). The oauth-integrations edge fn no longer exchanges the code on the
 * provider redirect; it bounces here. This route:
 *   1. requires the signed-in admin session (the JWT user must equal the state user —
 *      enforced by the edge fn),
 *   2. reads + CLEARS the HttpOnly single-use nonce cookie set by /connect (browser
 *      binding — a state opened in another browser has no matching cookie),
 *   3. forwards {code, state, nonce} to op=complete, which consumes the nonce
 *      atomically (replay → 409) before any token exchange,
 *   4. redirects to /settings/integrations with ok=1 or err=<reason>.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const secure = isSecureRequest(request.url, request.headers.get("x-forwarded-proto"));
  const back = (params: Record<string, string>) => {
    // Relative on purpose: under `next start` request.url says localhost whatever address the browser uses,
    // and a person who opened 127.0.0.1 would land signed out on another host.
    return new Response(null, {
      status: 302,
      headers: { Location: `/settings/integrations?${new URLSearchParams(params)}`, "Set-Cookie": clearNonceCookieHeader(secure) },
    });
  };

  const nonce = readNonceCookie(request.headers.get("cookie"));
  if (url.searchParams.get("error")) return back({ err: "oauth" });
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) return back({ err: "bad" });
  if (!nonce) return back({ err: "no_browser_binding" });

  const auth = await requireAdmin();
  if (!auth.ok) return back({ err: "session" });
  const token = await sessionAccessToken(auth.sb);
  if (!token) return back({ err: "session" });

  try {
    const res = await oauthIntegrations(token, { op: "complete", code, state, nonce });
    const provider = typeof res.provider === "string" ? res.provider : "";
    return back(provider ? { ok: "1", provider } : { ok: "1" });
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).slice(0, 120);
    return back({ err: msg || "bad" });
  }
}
