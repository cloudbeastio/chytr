import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { getCase, updateCase } from "@/lib/cases";

/** GET /cockpit/api/cases/:id */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const item = await getCase(auth.sb, id);
    if (!item) return jsonErr("not found", 404);
    return jsonOk({ ok: true, case: item });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

/**
 * PATCH /cockpit/api/cases/:id — direct field write (no approval card; see
 * lib/cases.ts header). Body: any of { title, description, status,
 * project_id, source_activity_id, resolution, resolved_at }.
 */
export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body = await readJson<{
    title?: string;
    description?: string | null;
    status?: string;
    project_id?: string | null;
    source_activity_id?: string | null;
    resolution?: string | null;
    resolved_at?: string | null;
  }>(request);
  if (!body) return jsonErr("JSON body required", 400);
  try {
    const item = await updateCase(auth.sb, id, {
      title: body.title,
      description: body.description,
      status: body.status,
      projectId: body.project_id,
      sourceActivityId: body.source_activity_id,
      resolution: body.resolution,
      resolvedAt: body.resolved_at,
    });
    return jsonOk({ ok: true, case: item });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 400);
  }
}
