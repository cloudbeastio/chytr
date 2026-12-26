import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";

type Body = { resolution?: string; outcome?: string };

/** POST /cockpit/api/escalations/:id/resolve — human close via task_escalation_resolve. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const body = await readJson<Body>(request);
  const resolution = body?.resolution?.trim() ?? "";
  if (!resolution) return jsonErr("resolution required", 400);

  const { data, error } = await auth.sb.rpc("cockpit_escalation_resolve", {
    p_escalation_id: id,
    p_resolution: resolution,
    p_outcome: body?.outcome?.trim() || "resolved",
  });
  if (error) {
    const code = error.code === "42501" ? 403 : 400;
    return jsonErr(error.message, code);
  }
  return jsonOk(data as object);
}