import {
  LlmAdminError,
  llmStatusFor,
  PROVIDER_KEY_RE,
  redactSecret,
  setLlmProviderEnabled,
} from "@/lib/llms";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/** POST /cockpit/api/llms/providers/:providerKey/disable — kill switch. Vault secret stays. */
export async function POST(
  _request: Request,
  ctx: { params: Promise<{ providerKey: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { providerKey: raw } = await ctx.params;
  const providerKey = decodeURIComponent(raw || "").trim();
  if (!PROVIDER_KEY_RE.test(providerKey)) return jsonErr("invalid providerKey");
  try {
    const provider = await setLlmProviderEnabled(auth.sb, providerKey, false);
    return jsonOk({ ok: true, provider });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const status = e instanceof LlmAdminError ? llmStatusFor(e) : 500;
    return jsonErr(redactSecret(msg, null), status);
  }
}
