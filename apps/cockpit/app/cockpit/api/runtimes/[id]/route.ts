import {
  updateAgentRuntime,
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

const CURSOR_CLOUD_SENTINEL = "cursor-cloud://dispatch";

type PatchBody = {
  name?: string;
  runtime?: string;
  endpointUrl?: string;
  token?: string;
  enabled?: boolean;
};

/**
 * PATCH /cockpit/api/runtimes/:id — rename / retarget / enable a runtime.
 * Keyed by id, so a rename keeps the same row and every
 * ops.job_definitions.primary_runtime_id binding. Omitted fields are unchanged;
 * omit `token` to keep the Vault secret.
 */
export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!id) return jsonErr("id required");

  const body = await readJson<PatchBody>(request);
  if (!body) return jsonErr("body required");

  const patch: {
    name?: string;
    runtime?: AgentRuntimeKind;
    endpointUrl?: string;
    token?: string;
    enabled?: boolean;
  } = {};

  if (body.name !== undefined) {
    const name = body.name.trim();
    if (!name) return jsonErr("name required");
    patch.name = name;
  }
  if (body.runtime !== undefined) {
    const runtime = body.runtime as AgentRuntimeKind;
    if (!RUNTIMES.has(runtime)) return jsonErr("invalid runtime");
    patch.runtime = runtime;
  }
  if (body.endpointUrl !== undefined) {
    const endpointUrl = body.endpointUrl.trim();
    const kind =
      patch.runtime ??
      (body.runtime as AgentRuntimeKind | undefined);
    const isCloud = kind === "cursor_cloud";
    if (!endpointUrl && !isCloud) return jsonErr("endpointUrl required");
    patch.endpointUrl = isCloud
      ? CURSOR_CLOUD_SENTINEL
      : endpointUrl;
  }
  // A blank token means "keep the existing one" — never clears the Vault secret.
  if (body.token !== undefined && body.token.trim()) {
    patch.token = body.token.trim();
  }
  if (body.enabled !== undefined) patch.enabled = Boolean(body.enabled);

  if (Object.keys(patch).length === 0) return jsonErr("no fields to update");

  try {
    const row = await updateAgentRuntime(auth.sb, id, patch);
    return jsonOk({ ok: true, runtime: row });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
