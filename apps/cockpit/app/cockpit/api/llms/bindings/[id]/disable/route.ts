import {
  BINDING_ID_RE,
  LlmAdminError,
  llmStatusFor,
  redactSecret,
  setLlmBindingEnabled,
} from "@/lib/llms";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/** POST /cockpit/api/llms/bindings/:id/disable — kill switch. Row stays. */
export async function POST(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!id || !BINDING_ID_RE.test(id)) return jsonErr("invalid id");
  try {
    const binding = await setLlmBindingEnabled(auth.sb, id, false);
    return jsonOk({ ok: true, binding });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const status = e instanceof LlmAdminError ? llmStatusFor(e) : 500;
    return jsonErr(redactSecret(msg, null), status);
  }
}
