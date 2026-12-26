import {
  listAgentRuntimes,
  upsertAgentRuntime,
  type AgentRuntimeKind,
} from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

const RUNTIMES = new Set<AgentRuntimeKind>([
  "cursor_automation",
  "claude_ccr",
  "claude_ccma",
  "cursor_cloud",
  "grok_bot",
]);

/** Fixed dispatch marker for in-app Cursor Cloud (API key = Integrations). */
const CURSOR_CLOUD_SENTINEL = "cursor-cloud://dispatch";

/** GET /cockpit/api/runtimes?all=1 — ops.agent_runtimes. */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const includeDisabled = url.searchParams.get("all") === "1";
  try {
    const runtimes = await listAgentRuntimes(auth.sb, { includeDisabled });
    return jsonOk({ ok: true, runtimes });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

type CreateBody = {
  name?: string;
  runtime?: string;
  endpointUrl?: string;
  token?: string;
  enabled?: boolean;
};

/** POST /cockpit/api/runtimes — upsert agent runtime (token → Vault). */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<CreateBody>(request);
  const name = body?.name?.trim() || "";
  const runtime = (body?.runtime || "") as AgentRuntimeKind;
  if (!name) return jsonErr("name required");
  if (!RUNTIMES.has(runtime)) return jsonErr("invalid runtime");

  const isCloud = runtime === "cursor_cloud";
  const endpointUrl = isCloud
    ? CURSOR_CLOUD_SENTINEL
    : body?.endpointUrl?.trim() || "";
  const token = body?.token?.trim() || "";

  if (!isCloud && !endpointUrl) return jsonErr("endpointUrl required");
  // cursor_cloud: Integrations API key — no Agents-tab Vault webhook token.
  if (!isCloud && !token) return jsonErr("token required");

  try {
    const row = await upsertAgentRuntime(auth.sb, {
      name,
      runtime,
      endpointUrl,
      ...(token ? { token } : {}),
      enabled: body?.enabled ?? true,
    });
    return jsonOk({ ok: true, runtime: row }, { status: 201 });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
