import { jsonResponse } from "../_shared/cors.ts";

const FN = "mcp";
const MCP_RESOURCE_URL = Deno.env.get("MCP_RESOURCE_URL")?.replace(/\/$/, "").trim();
const MCP_PUBLIC_ORIGIN = Deno.env.get("MCP_PUBLIC_ORIGIN")?.replace(/\/$/, "").trim();

/** `x-forwarded-host` in Edge is often the internal host, not the public custom domain. */
function isUnusableForwardedHost(h: string): boolean {
  const s = h.toLowerCase();
  if (!s) return true;
  if (s === "edge-runtime.supabase.com") return true;
  if (s.startsWith("127.") || s === "localhost" || s.startsWith("localhost:")) return true;
  return false;
}

/**
 * Canonical public MCP URL for RFC 9728 + `WWW-Authenticate` (Claude, ChatGPT).
 * `req.url` in Edge is often rewritten; `x-forwarded-host` can be `edge-runtime.supabase.com`.
 * 1) `MCP_RESOURCE_URL` (full, e.g. `https://example.com/functions/v1/mcp`).
 * 2) `MCP_PUBLIC_ORIGIN` + `/functions/v1/mcp`.
 * 3) `x-forwarded-*` + Host when not internal.
 * 4) `req.url` origin + `/functions/v1/mcp` (last resort; set `MCP_RESOURCE_URL` in production).
 */
function mcpResourceUrlFromEnv(): string | null {
  if (MCP_RESOURCE_URL) return MCP_RESOURCE_URL;
  if (MCP_PUBLIC_ORIGIN) return `${MCP_PUBLIC_ORIGIN}/functions/v1/${FN}`;
  return null;
}

export function mcpResourceUrl(req: Request): string {
  const o = mcpResourceUrlFromEnv();
  if (o) return o;
  const proto = (req.headers.get("x-forwarded-proto") ?? "https").split(",")[0]?.trim() || "https";
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0]
    ?.trim();
  if (host && !isUnusableForwardedHost(host)) {
    return `${proto}://${host}/functions/v1/${FN}`;
  }
  const u = new URL(req.url);
  return `${u.origin}/functions/v1/${FN}`;
}

/**
 * Authorization server URL returned in resource metadata.
 *
 * GoTrue's OIDC `issuer` in its discovery doc is always `SUPABASE_URL/auth/v1`
 * (*.supabase.co), but custom domains proxy `/auth/v1/*` to the same GoTrue.
 * RFC 8414-strict clients (Claude) compare the `issuer` claim and reject mismatches.
 *
 * Cursor's MCP OAuth client, however, constructs the authorize URL from the
 * *resource* origin if the authorization_servers origin differs — hitting
 * `<resource_origin>/authorize` instead of the discovered `authorization_endpoint`.
 * Returning the auth server on the **same origin as the resource** (custom domain)
 * makes Cursor's discovery work since `/auth/v1/.well-known/*` is proxied.
 *
 * Priority:
 *  1. MCP_AUTH_SERVER env (explicit override)
 *  2. Same origin as the resource URL + `/auth/v1`
 *  3. SUPABASE_URL + `/auth/v1` (fallback)
 */
const MCP_AUTH_SERVER = Deno.env.get("MCP_AUTH_SERVER")?.replace(/\/$/, "").trim();

export function authorizationServerBase(req?: Request): string {
  if (MCP_AUTH_SERVER) return MCP_AUTH_SERVER;
  try {
    const resUrl = req ? mcpResourceUrl(req) : mcpResourceUrlFromEnv();
    if (resUrl) {
      const origin = new URL(resUrl).origin;
      return `${origin}/auth/v1`;
    }
  } catch { /* fall through */ }
  const base = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
  return `${base}/auth/v1`;
}

export function resourceMetadataBody(req: Request): Record<string, unknown> {
  return {
    resource: mcpResourceUrl(req),
    authorization_servers: [authorizationServerBase(req)],
    scopes_supported: ["openid", "email", "profile"],
  };
}

/** 401 JSON-RPC for MCP clients (RFC 9728 discovery). */
export function mcpUnauthorizedJsonRpc(req: Request, id: unknown): Response {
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
