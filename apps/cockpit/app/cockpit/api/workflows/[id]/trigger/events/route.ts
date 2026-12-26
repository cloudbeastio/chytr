import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const EVENT_COLS =
  "id,trigger_source,object,op,row_id,dedupe_key,status,skip_reason,run_id,error,attempts,created_at";

/** GET /cockpit/api/workflows/:id/trigger/events — recent workflow_trigger_events (RLS). */
export async function GET(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!id?.trim() || !UUID_RE.test(id.trim())) return jsonErr("id required");
  const limit = Math.min(
    50,
    Math.max(1, Number(new URL(request.url).searchParams.get("limit")) || 20),
  );
  const { data, error } = await auth.sb
    .from("workflow_trigger_events")
    .select(EVENT_COLS)
    .eq("template_id", id.trim())
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) return jsonErr(error.message, 400);
  return jsonOk({ ok: true, events: data ?? [] });
}
