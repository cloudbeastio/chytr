import { NextResponse } from "next/server";
import { jsonOk, requireUser } from "@/lib/api/http";
import { archiveClassifierFlow, classifierErrorBody } from "@/lib/classifiers";

type Ctx = { params: Promise<{ flowKey: string }> };

/**
 * POST /cockpit/api/classifiers/flows/:flowKey/archive — soft delete. The flow
 * is forced disabled and hidden from default lists. Owner or admin only
 * (enforced in the RPC, so a missing grant returns 403).
 */
export async function POST(_request: Request, ctx: Ctx) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { flowKey } = await ctx.params;
  try {
    const data = await archiveClassifierFlow(auth.sb, flowKey ?? "", true);
    return jsonOk({ ok: true, ...data });
  } catch (e) {
    const mapped = classifierErrorBody(e);
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

/** DELETE /cockpit/api/classifiers/flows/:flowKey/archive — restore (comes back disabled). */
export async function DELETE(_request: Request, ctx: Ctx) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { flowKey } = await ctx.params;
  try {
    const data = await archiveClassifierFlow(auth.sb, flowKey ?? "", false);
    return jsonOk({ ok: true, ...data });
  } catch (e) {
    const mapped = classifierErrorBody(e);
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}
