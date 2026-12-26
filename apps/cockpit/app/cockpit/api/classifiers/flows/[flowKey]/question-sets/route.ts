import { NextResponse } from "next/server";
import { jsonOk, readJson, requireUser } from "@/lib/api/http";
import { classifierErrorBody, createClassifierQuestionSet } from "@/lib/classifiers";

type Ctx = { params: Promise<{ flowKey: string }> };

/**
 * POST /cockpit/api/classifiers/flows/:flowKey/question-sets
 * Appends an immutable version. Body: { questions, retrieval_spec?, pin? }.
 * pin defaults false — the settings UI sends pin:true when saving an edit.
 */
export async function POST(request: Request, ctx: Ctx) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { flowKey } = await ctx.params;
  const body = await readJson<{
    questions?: unknown;
    retrieval_spec?: unknown;
    pin?: boolean;
  }>(request);
  if (!body) {
    return NextResponse.json({ ok: false, error: "body required" }, { status: 400 });
  }
  try {
    const data = await createClassifierQuestionSet(auth.sb, flowKey ?? "", {
      questions: body.questions,
      retrieval_spec: body.retrieval_spec,
      pin: body.pin,
    });
    return jsonOk({ ok: true, ...data }, { status: 201 });
  } catch (e) {
    const mapped = classifierErrorBody(e);
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}
