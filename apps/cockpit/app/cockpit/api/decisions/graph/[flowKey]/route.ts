import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import type { DecisionGraphDetail } from "@/lib/decisionsGraph";
import { decisionRpcStatus, pathFromDetail, type GraphEvalSource } from "@/lib/decisionPath";

/**
 * GET/PATCH /cockpit/api/decisions/graph/:flowKey — Trigger → Decide → Gate → Act
 * config (T#######) plus `live_path` from the newest recorded run (T#######).
 * Test/dry-run is the sibling POST …/test route. This route does not execute.
 */

type PatchBody = {
  enabled?: boolean;
  act_policy?: unknown;
  act_allowlist?: string[];
  binding_enabled?: Array<{ instance_name: string; enabled: boolean }>;
};

function withLivePath(data: unknown) {
  const detail = data as GraphEvalSource & DecisionGraphDetail;
  return { ...detail, live_path: pathFromDetail(detail, { source: "live" }) };
}

export async function GET(
  _request: Request,
  ctx: { params: Promise<{ flowKey: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { flowKey } = await ctx.params;
  if (!flowKey?.trim()) return jsonErr("flowKey required");

  const { data, error } = await auth.sb.rpc("decisions_graph_get", {
    p_flow_key: flowKey.trim(),
  });
  if (error) {
    const msg = error.message || "decisions_graph_get failed";
    return jsonErr(msg, decisionRpcStatus(msg));
  }
  if (!data || typeof data !== "object") return jsonErr("empty graph", 500);
  return jsonOk({ ok: true, ...withLivePath(data) });
}

export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ flowKey: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { flowKey } = await ctx.params;
  if (!flowKey?.trim()) return jsonErr("flowKey required");
  const body = await readJson<PatchBody>(request);
  if (!body) return jsonErr("body required");

  const { data, error } = await auth.sb.rpc("decisions_graph_update", {
    p_flow_key: flowKey.trim(),
    p_enabled: body.enabled ?? null,
    p_act_policy: body.act_policy ?? null,
    p_act_allowlist: body.act_allowlist ?? null,
    p_binding_enabled: body.binding_enabled ?? null,
    p_actor_user_id: auth.user.id,
  });
  if (error) {
    const msg = error.message || "decisions_graph_update failed";
    return jsonErr(msg, decisionRpcStatus(msg));
  }
  if (!data || typeof data !== "object") return jsonErr("empty graph", 500);
  return jsonOk({ ok: true, ...withLivePath(data) });
}
