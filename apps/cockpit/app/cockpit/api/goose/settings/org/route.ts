// PATCH /cockpit/api/goose/settings/org (T#######, design §5.3)
import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";
import { gooseRpcError, isObject, readGooseSettings } from "@/lib/goose/server";
import { listLlmBindings, updateLlmBinding } from "@/lib/llms";

const ORG_KEYS = ["instructions", "tools", "limits", "retention_days", "voice", "quick_prompts"] as const;

export async function PATCH(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const body = await readJson<Record<string, unknown>>(request);
  if (!body || !isObject(body)) return jsonErr("invalid request body");

  const allowed = new Set<string>([...ORG_KEYS, "model_id"]);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) return jsonErr(`unknown setting: ${key}`);
  }

  const patch: Record<string, unknown> = {};
  for (const key of ORG_KEYS) {
    if (key in body) patch[key] = body[key];
  }

  let modelId: string | null = null;
  if ("model_id" in body) {
    const raw = body["model_id"];
    if (typeof raw !== "string" || raw.trim().length < 1 || raw.trim().length > 200) {
      return jsonErr("model_id must be text");
    }
    modelId = raw.trim();
  }

  if (Object.keys(patch).length === 0 && modelId === null) {
    return jsonErr("nothing to change");
  }

  if (Object.keys(patch).length > 0) {
    const { error } = await auth.sb.rpc("goose_org_settings_set", { p_actor: null, p_patch: patch });
    if (error) return gooseRpcError(error, "goose_org_settings_set failed");
  }

  // A database trigger audits goose-main binding changes as scope 'model_binding'.
  if (modelId !== null) {
    try {
      const { bindings } = await listLlmBindings(auth.sb);
      const binding = bindings.find((b) => b.instance_name === "goose-main");
      if (!binding) return jsonErr("goose-main model binding not found", 404);
      if (binding.model_id !== modelId) await updateLlmBinding(auth.sb, binding.id, { modelId });
    } catch (e) {
      return jsonErr(e instanceof Error ? e.message : String(e), 500);
    }
  }

  try {
    const settings = await readGooseSettings(auth.sb, auth.user.id);
    return jsonOk({ ok: true, org: settings.org });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
