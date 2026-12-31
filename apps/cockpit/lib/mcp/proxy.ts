const UPSTREAM_TIMEOUT_MS = 55_000;

/**
 * Sends one MCP JSON-RPC POST to the `mcp` Edge Function and relays the answer.
 * app/api/mcp/route.ts checks the bearer and resolves the upstream URL before calling this.
 */
export async function proxyMcpPost(
  req: Request,
  upstream: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const body = await req.text();

    const upstreamHeaders: Record<string, string> = {
      Authorization: req.headers.get("authorization") ?? "",
      "Content-Type": req.headers.get("content-type") ?? "application/json",
      Accept: "application/json",
    };
    const clientSession = req.headers.get("mcp-session-id");
    if (clientSession) {
      upstreamHeaders["Mcp-Session-Id"] = clientSession;
    }

    // The Edge Function does not know the app's address; setup_status links to its screens.
    const appUrl = (process.env.COCKPIT_APP_URL ?? "").trim().replace(/\/+$/, "");
    upstreamHeaders["X-Cockpit-Origin"] = appUrl || new URL(req.url).origin;

    const res = await fetchImpl(upstream, {
      method: "POST",
      headers: upstreamHeaders,
      body,
      signal: controller.signal,
    });

    // `mcp` answers a notification with 204. The Response constructor throws if a 204, 205 or 304
    // is given a body, even an empty string.
    const noBody = res.status === 204 || res.status === 205 || res.status === 304;

    const headers: Record<string, string> = {};

    if (!noBody) {
      headers["Content-Type"] = res.headers.get("content-type") ?? "application/json";
    }

    const www = res.headers.get("www-authenticate");
    if (www) headers["WWW-Authenticate"] = www;

    // The server mints the session id; the client must see it to send it back on later requests.
    const upstreamSession = res.headers.get("mcp-session-id");
    if (upstreamSession) {
      headers["Mcp-Session-Id"] = upstreamSession;
    }

    if (noBody) {
      return new Response(null, { status: res.status, headers });
    }

    const text = await res.text();
    return new Response(text, { status: res.status, headers });
  } catch (e) {
    const aborted = e instanceof Error && e.name === "AbortError";
    return Response.json(
      {
        jsonrpc: "2.0",
        error: {
          code: -32603,
          message: aborted
            ? "upstream timeout"
            : e instanceof Error
              ? e.message
              : "upstream error",
        },
        id: null,
      },
      { status: aborted ? 504 : 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
