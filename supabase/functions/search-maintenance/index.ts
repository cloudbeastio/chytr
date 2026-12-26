import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { isServiceRequest } from "../_shared/serviceAuth.ts";

type Mode = "daily" | "weekly" | "monthly";

const MODES: readonly Mode[] = ["daily", "weekly", "monthly"] as const;

function svc(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("missing supabase service env");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function runDaily(sb: SupabaseClient) {
  const { data, error } = await sb.rpc("search_maintenance_daily");
  if (error) throw error;
  return { mode: "daily" as const, result: data };
}

async function runWeekly(sb: SupabaseClient) {
  const { data, error } = await sb.rpc("search_maintenance_weekly");
  if (error) throw error;
  return { mode: "weekly" as const, result: data };
}

async function runMonthlyAnalyze(sb: SupabaseClient) {
  // Note: REINDEX CONCURRENTLY cannot run via RPC (needs no outer tx).
  // Those are handled by pg_cron directly. This endpoint only runs ANALYZE.
  const { data, error } = await sb.rpc("search_maintenance_monthly_analyze");
  if (error) throw error;
  return { mode: "monthly" as const, result: data, note: "analyze only; reindex runs via pg_cron" };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "POST required" }), {
      status: 405, headers: { "Content-Type": "application/json" },
    });
  }
  if (!isServiceRequest(req)) {
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401, headers: { "Content-Type": "application/json" },
    });
  }

  let mode: Mode;
  try {
    const body = (await req.json()) as { mode?: string };
    if (!body.mode || !MODES.includes(body.mode as Mode)) {
      return new Response(
        JSON.stringify({ error: `mode must be one of ${MODES.join(", ")}` }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
    mode = body.mode as Mode;
  } catch {
    return new Response(JSON.stringify({ error: "invalid json" }), {
      status: 400, headers: { "Content-Type": "application/json" },
    });
  }

  const sb = svc();
  const t0 = Date.now();
  try {
    let payload;
    switch (mode) {
      case "daily":   payload = await runDaily(sb); break;
      case "weekly":  payload = await runWeekly(sb); break;
      case "monthly": payload = await runMonthlyAnalyze(sb); break;
    }
    return new Response(
      JSON.stringify({ ok: true, duration_ms: Date.now() - t0, ...payload }),
      { headers: { "Content-Type": "application/json" } }
    );
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    console.error(`search-maintenance ${mode} failed:`, m);
    return new Response(
      JSON.stringify({ ok: false, mode, error: m, duration_ms: Date.now() - t0 }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
});
