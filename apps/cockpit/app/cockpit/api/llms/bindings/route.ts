import {
  createLlmBinding,
  FLOATING_MODEL_RE,
  INSTANCE_NAME_RE,
  LlmAdminError,
  LLM_ROLES,
  llmStatusFor,
  listLlmBindings,
  PROVIDER_KEY_RE,
  redactSecret,
  type LlmRole,
} from "@/lib/llms";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

function fail(e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  const status = e instanceof LlmAdminError ? llmStatusFor(e) : 500;
  return jsonErr(redactSecret(msg, null), status);
}

/** GET /cockpit/api/llms/bindings — instances plus flow options. */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const { bindings, flows } = await listLlmBindings(auth.sb);
    return jsonOk({ ok: true, bindings, flows });
  } catch (e) {
    return fail(e);
  }
}

type CreateBody = {
  instanceName?: string;
  flowKey?: string;
  role?: string;
  providerKey?: string;
  modelId?: string;
  params?: unknown;
  enabled?: boolean;
};

function parseParams(value: unknown): { ok: true; params: Record<string, unknown> } | { ok: false; error: string } {
  if (value == null || value === "") return { ok: true, params: {} };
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
  if (typeof value === "object" && !Array.isArray(value)) {
    return { ok: true, params: value as Record<string, unknown> };
  }
  return { ok: false, error: "params must be a json object" };
}

/** POST /cockpit/api/llms/bindings — pinned model_id required. */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<CreateBody>(request);
  const instanceName = body?.instanceName?.trim() || "";
  const flowKey = body?.flowKey?.trim() || "";
  const role = (body?.role || "") as LlmRole;
  const providerKey = body?.providerKey?.trim() || "";
  const modelId = body?.modelId?.trim() || "";
  if (!INSTANCE_NAME_RE.test(instanceName)) {
    return jsonErr("instanceName must match ^[a-z0-9][a-z0-9-]{0,80}$");
  }
  if (!flowKey) return jsonErr("flowKey required");
  if (!(LLM_ROLES as readonly string[]).includes(role)) {
    return jsonErr("role must be primary, shadow, or escalation");
  }
  if (!PROVIDER_KEY_RE.test(providerKey)) return jsonErr("invalid providerKey");
  if (!modelId || FLOATING_MODEL_RE.test(modelId)) {
    return jsonErr("modelId must be a pinned id, not a floating alias");
  }
  const params = parseParams(body?.params);
  if (!params.ok) return jsonErr(params.error);
  try {
    const binding = await createLlmBinding(auth.sb, {
      instanceName,
      flowKey,
      role,
      providerKey,
      modelId,
      params: params.params,
      enabled: body?.enabled ?? false,
    });
    return jsonOk({ ok: true, binding }, { status: 201 });
  } catch (e) {
    return fail(e);
  }
}
