// GET | PATCH /cockpit/api/goose/settings (T#######, design §5.3)

import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { gooseRpcError, isObject, readGooseSettings, type Sb } from "@/lib/goose/server";
import { isWorkspaceAdmin } from "@/lib/auth/workspaceAdmin";
import { listLlmBindings } from "@/lib/llms";

async function respond(sb: Sb, userId: string) {
  try {
    const settings = await readGooseSettings(sb, userId);
    const isAdmin = await isWorkspaceAdmin(sb, userId);
    let model: { binding_id: string; provider_key: string; model_id: string } | null = null;
    if (isAdmin) {
      try {
        const { bindings } = await listLlmBindings(sb);
        const b = bindings.find((x) => x.instance_name === "goose-main");
        if (b) model = { binding_id: b.id, provider_key: b.provider_key, model_id: b.model_id };
      } catch {
        model = null;
      }
    }
    return jsonOk({ ok: true, user: settings.user, org: settings.org, is_admin: isAdmin, model });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  return respond(auth.sb, auth.user.id);
}

export async function PATCH(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const body = await readJson<Record<string, unknown>>(request);
  if (body === null || !isObject(body)) return jsonErr("invalid request body");

  const liveVoice = body.live_voice_enabled;
  const pageBar = body.page_bar_default;

  const hasLive = liveVoice !== undefined;
  const hasPageBar = pageBar !== undefined;

  if (hasLive && typeof liveVoice !== "boolean") return jsonErr("live_voice_enabled must be true or false");
  if (hasPageBar && pageBar !== "composer" && pageBar !== "docked") return jsonErr("page_bar_default must be composer or docked");
  if (!hasLive && !hasPageBar) return jsonErr("nothing to change");

  const { error } = await auth.sb.rpc("goose_user_settings_set", {
    p_actor: null,
    p_live_voice_enabled: hasLive ? (liveVoice as boolean) : null,
    p_page_bar_default: hasPageBar ? (pageBar as string) : null,
  });
  if (error) return gooseRpcError(error, "goose_user_settings_set failed");

  return respond(auth.sb, auth.user.id);
}
