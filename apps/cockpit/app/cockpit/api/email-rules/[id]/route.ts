import { deleteEmailRule, emailRuleStatusFor, updateEmailRule, type EmailRuleInput } from "@/lib/emailRules";
import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** PATCH /cockpit/api/email-rules/[id] — change match, pattern, outcome, order, on/off or notes. */
export async function PATCH(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return jsonErr("bad id");
  try {
    const item = await updateEmailRule(auth.sb, id, await readJson<EmailRuleInput>(request));
    return jsonOk({ ok: true, item });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), emailRuleStatusFor(e));
  }
}

/** DELETE /cockpit/api/email-rules/[id] */
export async function DELETE(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return jsonErr("bad id");
  try {
    await deleteEmailRule(auth.sb, id);
    return jsonOk({ ok: true });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), emailRuleStatusFor(e));
  }
}
