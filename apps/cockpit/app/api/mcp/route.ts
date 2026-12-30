/**
 * MCP JSON-RPC surface — proxies to cb-main Edge `mcp`.
 * Path: GET/POST /api/mcp (Bearer PAT or JWT; not cookie-session).
 */
import { proxyMcpPost } from "@/lib/mcp/proxy";
import { mcpUpstreamUrl } from "@/lib/mcp/resource";

export const runtime = "nodejs";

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

  return proxyMcpPost(req, upstream);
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
