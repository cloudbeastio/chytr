import { jsonErr, jsonOk, requireAdmin } from "@/lib/api/http";

/** POST /cockpit/api/escalations/:id/reassign — move to current CoS runtime. */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const { data, error } = await auth.sb.rpc("cockpit_escalation_reassign", {
    p_task_id: id,
  });
  if (error) {
    const code = error.code === "42501" ? 403 : error.code === "22023" ? 400 : 500;
    return jsonErr(error.message, code);
  }
  return jsonOk(data as object);
}