import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import type { DecisionGraphDetail } from "@/lib/decisionsGraph";
import {
  decisionRpcStatus,
  normalizeFixtureAnswers,
  pathFromDetail,
  type GraphEvalSource,
} from "@/lib/decisionPath";

/**
 * POST /cockpit/api/decisions/graph/:flowKey/test
 * Dry-run the saved flow against fixture answers. Writes nothing.
 */

type TestBody = { answers?: unknown };

export async function POST(
  request: Request,
  ctx: { params: Promise<{ flowKey: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { flowKey } = await ctx.params;
  if (!flowKey?.trim() || flowKey.trim() === "new") return jsonErr("flowKey required");

  const body = await readJson<TestBody>(request);
  if (!body) return jsonErr("body required");
  const fixture = normalizeFixtureAnswers(body.answers ?? []);
  if (!fixture.ok) return jsonErr(fixture.error);

  const { data, error } = await auth.sb.rpc("decisions_graph_get", {
    p_flow_key: flowKey.trim(),
  });
  if (error) {
    const msg = error.message || "decisions_graph_get failed";
    return jsonErr(msg, decisionRpcStatus(msg));
  }
  if (!data || typeof data !== "object") return jsonErr("empty graph", 500);
  const detail = data as GraphEvalSource & DecisionGraphDetail;
  const path = pathFromDetail(detail, { source: "test", answers: fixture.answers });
  return jsonOk(path);
}
