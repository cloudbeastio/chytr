import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { createCase, listCases } from "@/lib/cases";

/** GET /cockpit/api/cases?status=&account_id=&project_id=&outcome_id=&q= */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const url = new URL(request.url);
    const cases = await listCases(auth.sb, {
      status: url.searchParams.get("status") || undefined,
      accountId: url.searchParams.get("account_id") || undefined,
      projectId: url.searchParams.get("project_id") || undefined,
      outcomeId: url.searchParams.get("outcome_id") || undefined,
      q: url.searchParams.get("q") || undefined,
    });
    return jsonOk({ ok: true, cases, count: cases.length });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

/**
 * POST /cockpit/api/cases — create a case directly (no approval card; see
 * lib/cases.ts header). Body: { title, description?, account_id, project_id?,
 * source_activity_id?, status? }.
 */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<{
    title?: string;
    description?: string;
    account_id?: string;
    project_id?: string;
    source_activity_id?: string;
    status?: string;
  }>(request);
  if (!body?.title) return jsonErr("title is required", 400);
  if (!body?.account_id) return jsonErr("account_id is required", 400);
  try {
    const item = await createCase(auth.sb, {
      title: body.title,
      description: body.description,
      accountId: body.account_id,
      projectId: body.project_id,
      sourceActivityId: body.source_activity_id,
      status: body.status,
    });
    return jsonOk({ ok: true, case: item }, { status: 201 });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 400);
  }
}
