import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { runExtractionTask } from "../_shared/extractionTask.ts";
import { requireCronOrService } from "../_shared/cronAuth.ts";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  const cronAuth = await requireCronOrService(req);
  if (!cronAuth.ok) return cronAuth.res;
  try {
    const body = await req.json().catch(() => ({})) as { activity_id?: unknown };
    const activityId = typeof body.activity_id === "string" ? body.activity_id.trim() : "";
    if (!activityId) return json({ ok: false, error: "activity_id required" }, 400);

    const url = Deno.env.get("SUPABASE_URL");
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !key) throw new Error("missing service env");
    const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const result = await runExtractionTask(sb, activityId);
    return json({ ok: true, ...result });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(JSON.stringify({ evt: "extraction_route_fail", error: message }));
    return json({ ok: false, error: "extraction_route_fail" }, 500);
  }
});
