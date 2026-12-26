import { emailReportCounts, emailRuleStatusFor, loadEmailReport } from "@/lib/emailRules";
import { jsonErr, jsonOk, requireAdmin } from "@/lib/api/http";

/**
 * GET /cockpit/api/email-rules/report?days=7 — what Cockpit would have done with each
 * email thread, next to what it can see the Emails bot did. Read-only. Admin only.
 */
export async function GET(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const days = Number(new URL(request.url).searchParams.get("days") ?? "7");
  try {
    const items = await loadEmailReport(auth.sb, days);
    return jsonOk({ ok: true, items, counts: emailReportCounts(items) });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), emailRuleStatusFor(e));
  }
}
