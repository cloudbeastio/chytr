import { googleSyncStatus, listProviderConnections, oauthIntegrations, xPostsStatus } from "@/lib/cbmain";
import { jsonErr, jsonOk, requireAdmin } from "@/lib/api/http";
import { sessionAccessToken } from "@/lib/api/sessionToken";

/** Undefined instead of an error: the account list has to load even when an extra does not. */
async function optional<T>(p: Promise<T>): Promise<T | undefined> {
  try {
    return await p;
  } catch (e) {
    console.error("[integrations]", e instanceof Error ? e.message : e);
    return undefined;
  }
}

/**
 * GET /cockpit/api/integrations: active provider connections, the sync state of the Google ones, the state of
 * scheduled X posts, and the redirect address to register with Google, X or GitHub.
 */
export async function GET() {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  try {
    const token = await sessionAccessToken(auth.sb);
    const [connections, google, xPosts, info] = await Promise.all([
      listProviderConnections(auth.sb),
      optional(googleSyncStatus(auth.sb)),
      optional(xPostsStatus(auth.sb)),
      token ? optional(oauthIntegrations(token, { op: "info" })) : undefined,
    ]);
    return jsonOk({
      ok: true,
      connections,
      google: google ?? null,
      x_posts: xPosts ?? null,
      redirect_uri: typeof info?.redirect_uri === "string" ? info.redirect_uri : null,
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
