import { NextResponse } from "next/server";
import { jsonOk, readJson, requireUser } from "@/lib/api/http";
import {
  classifierErrorBody,
  getClassifierFlow,
  updateClassifierFlow,
} from "@/lib/classifiers";

type Ctx = { params: Promise<{ flowKey: string }> };

/** GET /cockpit/api/classifiers/flows/:flowKey */
export async function GET(_request: Request, ctx: Ctx) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { flowKey } = await ctx.params;
  try {
    const data = await getClassifierFlow(auth.sb, flowKey ?? "");
    return jsonOk({ ok: true, ...data });
  } catch (e) {
    const mapped = classifierErrorBody(e);
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

/**
 * PATCH /cockpit/api/classifiers/flows/:flowKey — metadata only.
 * Body: { description?, enabled?, act_policy?, act_allowlist? }
 */
export async function PATCH(request: Request, ctx: Ctx) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { flowKey } = await ctx.params;
  const body = await readJson<{
    description?: string;
    enabled?: boolean;
    act_policy?: unknown;
    act_allowlist?: string[];
  }>(request);
  if (!body) {
    return NextResponse.json({ ok: false, error: "body required" }, { status: 400 });
  }
  try {
    const data = await updateClassifierFlow(auth.sb, flowKey ?? "", body);
    return jsonOk({ ok: true, ...data });
  } catch (e) {
    const mapped = classifierErrorBody(e);
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}
