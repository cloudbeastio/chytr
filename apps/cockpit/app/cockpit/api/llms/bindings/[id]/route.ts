import {
  BINDING_ID_RE,
  FLOATING_MODEL_RE,
  INSTANCE_NAME_RE,
  LlmAdminError,
  LLM_ROLES,
  llmStatusFor,
  PROVIDER_KEY_RE,
  redactSecret,
  updateLlmBinding,
  type LlmRole,
} from "@/lib/llms";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

function fail(e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  const status = e instanceof LlmAdminError ? llmStatusFor(e) : 500;
  return jsonErr(redactSecret(msg, null), status);
}

type PatchBody = {
  instanceName?: string;
  flowKey?: string;
  role?: string;
  providerKey?: string;
  modelId?: string;
  params?: unknown;
  enabled?: boolean;
};

function parseParams(
  value: unknown,
): { ok: true; params: Record<string, unknown> } | { ok: false; error: string } {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { ok: false, error: "params must be a json object" };
      }
      return { ok: true, params: parsed as Record<string, unknown> };
    } catch {
      return { ok: false, error: "params must be a json object" };
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return { ok: true, params: value as Record<string, unknown> };
  }
  return { ok: false, error: "params must be a json object" };
}

/** PATCH /cockpit/api/llms/bindings/:id — omitted fields stay unchanged. */
export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!id || !BINDING_ID_RE.test(id)) return jsonErr("invalid id");

  const body = await readJson<PatchBody>(request);
  if (!body) return jsonErr("body required");

  const patch: {
    instanceName?: string;
    flowKey?: string;
    role?: LlmRole;
    providerKey?: string;
    modelId?: string;
    params?: Record<string, unknown>;
    enabled?: boolean;
  } = {};

  if (body.instanceName !== undefined) {
    const instanceName = body.instanceName.trim();
    if (!INSTANCE_NAME_RE.test(instanceName)) {
      return jsonErr("instanceName must match ^[a-z0-9][a-z0-9-]{0,80}$");
    }
    patch.instanceName = instanceName;
  }
  if (body.flowKey !== undefined) {
    const flowKey = body.flowKey.trim();
    if (!flowKey) return jsonErr("flowKey required");
    patch.flowKey = flowKey;
  }
  if (body.role !== undefined) {
    if (!(LLM_ROLES as readonly string[]).includes(body.role)) {
      return jsonErr("role must be primary, shadow, or escalation");
    }
    patch.role = body.role as LlmRole;
  }
  if (body.providerKey !== undefined) {
    const providerKey = body.providerKey.trim();
    if (!PROVIDER_KEY_RE.test(providerKey)) return jsonErr("invalid providerKey");
    patch.providerKey = providerKey;
  }
  if (body.modelId !== undefined) {
    const modelId = body.modelId.trim();
    if (!modelId || FLOATING_MODEL_RE.test(modelId)) {
      return jsonErr("modelId must be a pinned id, not a floating alias");
    }
    patch.modelId = modelId;
  }
  if (body.params !== undefined) {
    const params = parseParams(body.params);
    if (!params.ok) return jsonErr(params.error);
    patch.params = params.params;
  }
  if (body.enabled !== undefined) patch.enabled = Boolean(body.enabled);

  if (Object.keys(patch).length === 0) return jsonErr("no fields to update");

  try {
    const binding = await updateLlmBinding(auth.sb, id, patch);
    return jsonOk({ ok: true, binding });
  } catch (e) {
    return fail(e);
  }
}
