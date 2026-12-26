import { NextResponse } from "next/server";
import { jsonOk, readJson, requireUser } from "@/lib/api/http";
import {
  classifierErrorBody,
  createClassifierFlow,
  listClassifierFlows,
} from "@/lib/classifiers";

/** GET /cockpit/api/classifiers/flows[?include_archived=true] — list flows + question sets. */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const includeArchived = new URL(request.url).searchParams.get("include_archived") === "true";
  try {
    const data = await listClassifierFlows(auth.sb, { includeArchived });
    return jsonOk({ ok: true, ...data });
  } catch (e) {
    const mapped = classifierErrorBody(e);
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

/**
 * POST /cockpit/api/classifiers/flows — create a flow and its first question set.
 * Body: { flow_key, description, questions, retrieval_spec?, enabled?, act_policy?, act_allowlist? }
 */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<{
    flow_key?: string;
    description?: string;
    questions?: unknown;
    retrieval_spec?: unknown;
    enabled?: boolean;
    act_policy?: unknown;
    act_allowlist?: string[];
  }>(request);
  if (!body) {
    return NextResponse.json({ ok: false, error: "body required" }, { status: 400 });
  }
  try {
    const data = await createClassifierFlow(auth.sb, {
      flow_key: body.flow_key ?? "",
      description: body.description ?? "",
      questions: body.questions,
      retrieval_spec: body.retrieval_spec,
      enabled: body.enabled,
      act_policy: body.act_policy,
      act_allowlist: body.act_allowlist,
    });
    return jsonOk({ ok: true, ...data }, { status: 201 });
  } catch (e) {
    const mapped = classifierErrorBody(e);
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}
