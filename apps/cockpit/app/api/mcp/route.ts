/**
 * MCP JSON-RPC surface — proxies to cb-main Edge `mcp`.
 * Path: GET/POST /api/mcp (Bearer PAT or JWT; not cookie-session).
 */
import { mcpUpstreamUrl } from "@/lib/mcp/resource";

export const runtime = "nodejs";

const UPSTREAM_TIMEOUT_MS = 55_000;

function unauthorized(req: Request): Response {
  const meta = `${new URL(req.url).origin}/.well-known/oauth-protected-resource`;
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: { code: -32001, message: "Unauthorized" },
      id: null,
    }),
    {
      status: 401,
      headers: {
        "Content-Type": "application/json",
        "WWW-Authenticate": `Bearer realm="mcp", resource_metadata="${meta}"`,
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "WWW-Authenticate",
      },
    },
  );
}

/** GET — discovery probe (no body). */
export async function GET(req: Request) {
  return unauthorized(req);
}

/** POST — JSON-RPC → cb-main Edge mcp. */
export async function POST(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  if (!auth.toLowerCase().startsWith("bearer ")) {
    return unauthorized(req);
  }

  let upstream: string;
  try {
    upstream = mcpUpstreamUrl();
  } catch (e) {
    return Response.json(
      {
        jsonrpc: "2.0",
        error: {
          code: -32603,
          message: e instanceof Error ? e.message : "config error",
        },
        id: null,
      },
      { status: 500 },
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const body = await req.text();
    const res = await fetch(upstream, {
      method: "POST",
      headers: {
        Authorization: auth,
        "Content-Type": req.headers.get("content-type") ?? "application/json",
        Accept: "application/json",
      },
      body,
      signal: controller.signal,
    });
    const text = await res.text();
    const headers: Record<string, string> = {
      "Content-Type": res.headers.get("content-type") ?? "application/json",
    };
    const www = res.headers.get("www-authenticate");
    if (www) headers["WWW-Authenticate"] = www;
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

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept",
      "Access-Control-Max-Age": "86400",
    },
  });
}
