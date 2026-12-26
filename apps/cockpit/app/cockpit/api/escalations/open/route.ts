import { jsonErr, jsonOk, requireAdmin } from "@/lib/api/http";

/** GET /cockpit/api/escalations/open — open escalation tasks (admin). */
export async function GET() {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const { data, error } = await auth.sb.rpc("cockpit_open_escalations_list");
  if (error) return jsonErr(error.message, 500);
  return jsonOk({ ok: true, escalations: data ?? [] });
}