import { NextResponse } from "next/server";
import { jsonOk, requireUser } from "@/lib/api/http";
import { classifierErrorBody, pinClassifierQuestionSet } from "@/lib/classifiers";

type Ctx = { params: Promise<{ flowKey: string; id: string }> };

/** POST /cockpit/api/classifiers/flows/:flowKey/question-sets/:id/pin */
export async function POST(_request: Request, ctx: Ctx) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { flowKey, id } = await ctx.params;
  try {
    const data = await pinClassifierQuestionSet(auth.sb, flowKey ?? "", id ?? "");
    return jsonOk({ ok: true, ...data });
  } catch (e) {
    const mapped = classifierErrorBody(e);
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}
