const DEFAULT_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, mcp-protocol-version",
};

function parseAllowedOrigins(): string[] {
  const raw = Deno.env.get("AUTH_ALLOWED_ORIGINS") ?? "";
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function corsForRequest(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin");
  const allowed = parseAllowedOrigins();
  if (allowed.length === 0) {
    return {
      ...DEFAULT_HEADERS,
      "Access-Control-Allow-Origin": origin ?? "*",
    };
  }
  const o = origin && allowed.includes(origin) ? origin : allowed[0];
  return {
    ...DEFAULT_HEADERS,
    "Access-Control-Allow-Origin": o,
  };
}

export function jsonResponse(
  body: unknown,
  req: Request,
  init: ResponseInit = {},
): Response {
  const headers = new Headers(init.headers);
  const c = corsForRequest(req);
  for (const [k, v] of Object.entries(c)) headers.set(k, v);
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify(body), { ...init, headers });
}

export function preflight(req: Request): Response | null {
  if (req.method !== "OPTIONS") return null;
  const headers = new Headers(corsForRequest(req));
  return new Response(null, { status: 204, headers });
}
