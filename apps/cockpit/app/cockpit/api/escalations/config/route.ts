import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";

type SaveBody = {
  cos_runtime_id?: string;
  reassign_open?: boolean;
  checkin_pending_escalate_hours?: number;
  messaging_ack_escalate_minutes?: number;
  messaging_joe_escalate_minutes?: number;
};

/** GET /cockpit/api/escalations/config — escalation settings (admin). */
export async function GET() {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const { data, error } = await auth.sb.rpc("cockpit_escalation_config_get");
  if (error) return jsonErr(error.message, 500);
  return jsonOk({ ok: true, ...(data as object) });
}

/** PATCH /cockpit/api/escalations/config — persist settings (+ optional reassign). */
export async function PATCH(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const body = await readJson<SaveBody>(request);
  const cos = body?.cos_runtime_id?.trim();
  if (!cos) return jsonErr("cos_runtime_id required", 400);

  const { data, error } = await auth.sb.rpc("cockpit_escalation_config_save", {
    p_cos_runtime_id: cos,
    p_reassign_open: Boolean(body?.reassign_open),
    p_checkin_pending_hours: body?.checkin_pending_escalate_hours ?? null,
    p_messaging_ack_minutes: body?.messaging_ack_escalate_minutes ?? null,
    p_messaging_joe_minutes: body?.messaging_joe_escalate_minutes ?? null,
  });
  if (error) {
    const code = error.code === "42501" ? 403 : error.code === "22023" ? 400 : 500;
    return jsonErr(error.message, code);
  }
  return jsonOk(data as object);
}