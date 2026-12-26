import {
  LlmAdminError,
  llmStatusFor,
  PROVIDER_KEY_RE,
  redactSecret,
  updateLlmProvider,
} from "@/lib/llms";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

function fail(e: unknown, secret?: string | null) {
  const msg = e instanceof Error ? e.message : String(e);
  const status = e instanceof LlmAdminError ? llmStatusFor(e) : 500;
  return jsonErr(redactSecret(msg, secret), status);
}

type PatchBody = {
  endpointUrl?: string;
  enabled?: boolean;
  token?: string;
};

/**
 * PATCH /cockpit/api/llms/providers/:providerKey
 * Blank token keeps the Vault secret.
 */
export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ providerKey: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { providerKey: raw } = await ctx.params;
  const providerKey = decodeURIComponent(raw || "").trim();
  if (!PROVIDER_KEY_RE.test(providerKey)) return jsonErr("invalid providerKey");

  const body = await readJson<PatchBody>(request);
  if (!body) return jsonErr("body required");

  const patch: { endpointUrl?: string; enabled?: boolean; token?: string | null } = {};
  if (body.endpointUrl !== undefined) {
    const endpointUrl = body.endpointUrl.trim();
    if (!endpointUrl.startsWith("https://")) {
      return jsonErr("endpointUrl must start with https://");
    }
    patch.endpointUrl = endpointUrl;
  }
  if (body.enabled !== undefined) patch.enabled = Boolean(body.enabled);
  const token = body.token?.trim() || "";
  if (token) patch.token = token;

  if (Object.keys(patch).length === 0) return jsonErr("no fields to update");

  try {
    const provider = await updateLlmProvider(auth.sb, providerKey, patch);
    return jsonOk({ ok: true, provider });
  } catch (e) {
    return fail(e, token);
  }
}
