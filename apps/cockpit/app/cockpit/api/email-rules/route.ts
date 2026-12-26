import { createEmailRule, emailRuleStatusFor, listEmailRules, type EmailRuleInput } from "@/lib/emailRules";
import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";

/** GET /cockpit/api/email-rules — every email sorting rule, lowest order first. Admin only. */
export async function GET() {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  try {
    return jsonOk({ ok: true, items: await listEmailRules(auth.sb) });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), emailRuleStatusFor(e));
  }
}

/** POST /cockpit/api/email-rules — add a rule. Admin only; RLS is the second line. */
export async function POST(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  try {
    const item = await createEmailRule(auth.sb, await readJson<EmailRuleInput>(request));
    return jsonOk({ ok: true, item }, { status: 201 });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), emailRuleStatusFor(e));
  }
}
