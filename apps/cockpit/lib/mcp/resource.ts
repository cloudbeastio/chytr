/** MCP resource URL + auth-server helpers (RFC 9728). */

export function supabaseBase(): string {
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
  if (!base) throw new Error("NEXT_PUBLIC_SUPABASE_URL unset");
  return base;
}

export function mcpResourceUrl(req: Request): string {
  const override = process.env.MCP_RESOURCE_URL?.replace(/\/$/, "").trim();
  if (override) return override;
  const u = new URL(req.url);
  return `${u.origin}/api/mcp`;
}

export function authorizationServerBase(): string {
  const override = process.env.MCP_AUTH_SERVER?.replace(/\/$/, "").trim();
  if (override) return override;
  return `${supabaseBase()}/auth/v1`;
}

export function mcpUpstreamUrl(): string {
  return `${supabaseBase()}/functions/v1/mcp`;
}
