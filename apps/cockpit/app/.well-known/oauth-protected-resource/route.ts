import { authorizationServerBase, mcpResourceUrl } from "@/lib/mcp/resource";

export const runtime = "nodejs";

/** RFC 9728 protected-resource metadata for /api/mcp. */
export async function GET(req: Request) {
  const body = {
    resource: mcpResourceUrl(req),
    authorization_servers: [authorizationServerBase()],
    scopes_supported: ["openid", "email", "profile"],
  };
  return Response.json(body, {
    headers: {
      "Cache-Control": "public, max-age=60",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
