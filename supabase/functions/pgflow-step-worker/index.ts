// pgflow-step-worker — the single Edge Function that executes pgflow step tasks (T####### P2).
// Design: docs/designs/pgflow-workflows-first.md §3.2 (Q4: ONE function with a router; split per-step
// later only if a handler proves noisy). Woken every 30s by pg_cron ('pgflow-step-worker-tick') while any
// flow is registered shadow/live; a manual POST drains the same way.
//
// AUTH: service bearer or the `x-cron-secret` header util.invoke_edge_function sends on every pg_cron
// tick (_shared/cronAuth.ts, migration 20261118170000). Ungated until 2026-11-18; a drain is idempotent
// and input-free, but an open endpoint still let anyone burn worker invocations.
//
// pgflow.* is closed to app roles (P0), so this worker reaches the engine ONLY through the
// service_role-only wrappers cockpit_flow_worker_register / _poll_tasks / _complete_task / _fail_task.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { createRouter, type HandlerCtx, type StepTask } from "./router.ts";
import { requireCronOrService } from "../_shared/cronAuth.ts";

const FUNCTION_NAME = "pgflow-step-worker";
const BATCH = 10;
const TIME_BUDGET_MS = 45_000; // stay inside the 30s tick + platform wall clock; leftovers wait one tick
const VISIBILITY_TIMEOUT_S = 60;

function svc(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("missing env");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { "X-Client-Info": FUNCTION_NAME } },
  });
}

function j(obj: unknown, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  const cronAuth = await requireCronOrService(req);
  if (!cronAuth.ok) return cronAuth.res;

  const sb = svc();
  const route = createRouter();
  const ctx: HandlerCtx = {
    rpc: async (name, args) => {
      const { data, error } = await sb.rpc(name, args);
      return { data, error: error ? { message: error.message, code: error.code } : null };
    },
  };

  const started = Date.now();
  let processed = 0;
  let completed = 0;
  let failed = 0;
  let parked = 0;
  const errors: string[] = [];

  try {
    const { data: workerId, error: we } = await sb.rpc("cockpit_flow_worker_register", {
      p_function_name: FUNCTION_NAME,
    });
    if (we) throw we;

    while (Date.now() - started < TIME_BUDGET_MS) {
      const { data: tasks, error: pe } = await sb.rpc("cockpit_flow_poll_tasks", {
        p_worker_id: workerId,
        p_qty: BATCH,
        p_vt: VISIBILITY_TIMEOUT_S,
      });
      if (pe) throw pe;
      const batch = (tasks ?? []) as StepTask[];
      if (batch.length === 0) break;

      for (const task of batch) {
        processed++;
        const result = await route(task, ctx);
        if (result.ok && result.park) {
          // Hold started. ops.work_items → done fires pgflow.complete_task.
          parked++;
          continue;
        }
        if (result.ok) {
          const { error } = await sb.rpc("cockpit_flow_complete_task", {
            p_run_id: task.run_id,
            p_step_slug: task.step_slug,
            p_task_index: task.task_index,
            p_output: result.data ?? {},
          });
          if (error) errors.push(`complete ${task.run_id}/${task.step_slug}: ${error.message}`);
          else completed++;
        } else {
          const { error } = await sb.rpc("cockpit_flow_fail_task", {
            p_run_id: task.run_id,
            p_step_slug: task.step_slug,
            p_task_index: task.task_index,
            p_error: result.error,
            p_retryable: result.retryable !== false,
          });
          if (error) errors.push(`fail ${task.run_id}/${task.step_slug}: ${error.message}`);
          failed++;
        }
      }
    }
    if (errors.length) console.error(`${FUNCTION_NAME} rpc errors:`, errors);
    return j({ ok: errors.length === 0, processed, completed, failed, parked, rpc_errors: errors.length, ms: Date.now() - started });
  } catch (e) {
    const msg = e instanceof Error ? e.message : JSON.stringify(e);
    console.error(`${FUNCTION_NAME} failed:`, msg, errors);
    return j({ ok: false, error: "worker_failed", processed, completed, failed, parked }, 500);
  }
});
