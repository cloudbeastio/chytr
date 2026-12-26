import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { decisionRpcStatus, validateDescription, validateFlowKey } from "@/lib/decisionPath";

/**
 * GET  /cockpit/api/decisions/graph — every decisions.flows row.
 * POST /cockpit/api/decisions/graph — admin create (disabled, hold-only).
 * Thin wrappers over decisions_graph_list / decisions_graph_create.
 */

type CreateBody = {
  flow_key?: unknown;
  description?: unknown;
  questions?: unknown;
};

export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { data, error } = await auth.sb.rpc("decisions_graph_list");
  if (error) {
    const msg = error.message || "decisions_graph_list failed";
    return jsonErr(msg, decisionRpcStatus(msg));
  }
  return jsonOk({ ok: true, ...(data as object) });
}

export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<CreateBody>(request);
  if (!body) return jsonErr("body required");
  if (body.questions != null && JSON.stringify(body.questions).length > 32_000) {
    return jsonErr("questions too large");
  }
  const flowKey = typeof body.flow_key === "string" ? body.flow_key : "";
  const description = typeof body.description === "string" ? body.description : "";
  const keyErr = validateFlowKey(flowKey);
  if (keyErr) return jsonErr(keyErr);
  const descErr = validateDescription(description);
  if (descErr) return jsonErr(descErr);

  const { data, error } = await auth.sb.rpc("decisions_graph_create", {
    p_flow_key: flowKey.trim(),
    p_description: description.trim(),
    p_questions: body.questions ?? null,
    p_actor_user_id: auth.user.id,
  });
  if (error) {
    const msg = error.message || "decisions_graph_create failed";
    return jsonErr(msg, decisionRpcStatus(msg));
  }
  return jsonOk({ ok: true, ...(data as object) });
}
