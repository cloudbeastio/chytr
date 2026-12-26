import { jsonResponse } from "../cors.ts";

const MCP_PUBLIC_ORIGIN = Deno.env.get("MCP_PUBLIC_ORIGIN")?.replace(/\/$/, "").trim();

/** `x-forwarded-host` in Edge is often the internal host, not the public custom domain. */
function isUnusableForwardedHost(h: string): boolean {
  const s = h.toLowerCase();
  if (!s) return true;
  if (s === "edge-runtime.supabase.com") return true;
  if (s.startsWith("127.") || s === "localhost" || s.startsWith("localhost:")) return true;
  return false;
}

function fnEnvKey(fnName: string): string {
  return fnName.toUpperCase().replace(/-/g, "_");
}

function mcpResourceUrlFromEnv(fnName: string): string | null {
  const specific = Deno.env.get(`MCP_${fnEnvKey(fnName)}_RESOURCE_URL`)?.replace(/\/$/, "").trim();
  if (specific) return specific;
  const generic = Deno.env.get("MCP_RESOURCE_URL")?.replace(/\/$/, "").trim();
  if (generic) {
    const suffix = `/functions/v1/${fnName}`;
    if (generic.endsWith(suffix)) return generic;
    if (generic.endsWith("/functions/v1/mcp")) {
      return `${generic.slice(0, -"/functions/v1/mcp".length)}${suffix}`;
    }
    return `${generic}${suffix}`;
  }
  if (MCP_PUBLIC_ORIGIN) return `${MCP_PUBLIC_ORIGIN}/functions/v1/${fnName}`;
  return null;
}

export function createResourceMeta(fnName: string) {
  function mcpResourceUrl(req: Request): string {
    const o = mcpResourceUrlFromEnv(fnName);
    if (o) return o;
    const proto = (req.headers.get("x-forwarded-proto") ?? "https").split(",")[0]?.trim() || "https";
    const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0]
      ?.trim();
    if (host && !isUnusableForwardedHost(host)) {
      return `${proto}://${host}/functions/v1/${fnName}`;
    }
    const u = new URL(req.url);
    return `${u.origin}/functions/v1/${fnName}`;
  }

  const MCP_AUTH_SERVER = Deno.env.get("MCP_AUTH_SERVER")?.replace(/\/$/, "").trim();

  function authorizationServerBase(req?: Request): string {
    if (MCP_AUTH_SERVER) return MCP_AUTH_SERVER;
    try {
      const resUrl = req ? mcpResourceUrl(req) : mcpResourceUrlFromEnv(fnName);
      if (resUrl) {
        const origin = new URL(resUrl).origin;
        return `${origin}/auth/v1`;
      }
    } catch { /* fall through */ }
    const base = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
    return `${base}/auth/v1`;
  }

  function resourceMetadataBody(req: Request): Record<string, unknown> {
    return {
      resource: mcpResourceUrl(req),
      authorization_servers: [authorizationServerBase(req)],
      scopes_supported: ["openid", "email", "profile"],
    };
  }

  function mcpUnauthorizedJsonRpc(req: Request, id: unknown): Response {
    const www = `Bearer resource_metadata="${mcpResourceUrl(req)}"`;
    return jsonResponse(
      { jsonrpc: "2.0", error: { code: -32_001, message: "Unauthorized" }, id: id ?? null },
      req,
      {
        status: 401,
        headers: { "WWW-Authenticate": www },
      },
    );
  }

  return {
    mcpResourceUrl,
    authorizationServerBase,
    resourceMetadataBody,
    mcpUnauthorizedJsonRpc,
  };
}
