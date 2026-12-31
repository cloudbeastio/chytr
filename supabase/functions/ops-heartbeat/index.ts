/**
 * ops-heartbeat — schedule gate + dispatch orchestrator.
 *
 * POST body:
 *   { "action": "tick" }       — cron; inside the allowed hours; mint todo tasks for due routines
 *   { "action": "bootstrap" }  — enable cron + meta job (admin JWT)
 *   { "action": "run_now" }    — skip TZ; mint all enabled due-ignored routines (admin JWT)
 *                                still requires master tick ON (the operator 2026-08-20)
 *
 * Auth: verify_jwt=false at the gateway; `tick` requires the service bearer or the
 *   x-cron-secret util.invoke_edge_function sends (_shared/cronAuth.ts);
 *   bootstrap / run_now require an admin user JWT.
 * ops schema is NOT PostgREST-exposed — all reads/writes via public RPCs.
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { cronDueNow, type HourWindow, parseWindow, windowOpen, zonedParts } from "./cronSchedule.ts";
import { runInstallNow, runInstallTick } from "./installTick.ts";
import { classifyProbeOutcome, type ProbeOutcome, shouldProbe } from "./workProbe.ts";
import { classifyMintOutcome } from "./routineMint.ts";
import { requireCronOrService } from "../_shared/cronAuth.ts";

const PROJECT_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
  Deno.env.get("SUPABASE_SECRET_KEY") ?? "";
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ??
  Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, x-client-info, apikey",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type JobBind = {
  name: string;
  enabled: boolean;
  primary_runtime_id: string | null;
  command: string | null;
  schedule_cron: string | null;
  /** 'scheduled' = the tick reviews it (cron-gated). 'instant' = event-driven,
   * fired per unit by its producer (spawn trigger / poll / direct dispatch) —
   * THE TICK NEVER WAKES IT (the operator, 2026-08-05; migration 20260805010500).
   * Null on a DB predating the column — treated as 'scheduled' (old behavior). */
  trigger_mode: string | null;
  /** Name of a public.ops_probe_<slug>() RETURNS integer function answering
   * "is there work?" — called after the cron-due check and BEFORE the ticket
   * pre-mint (the operator, 2026-08-05; migration 20260806134346). NULL = unconditional:
   * the job always fires when due because its work IS the check. A NAME ONLY,
   * never SQL — job_definitions is UI-writable; the DB CHECK constrains the
   * shape and shouldProbe() re-checks it client-side. */
  work_probe_fn: string | null;
  /** Standing project this fleet job belongs to (may be null). Projected since
   * 20260813004717 — unused by the tick; Cockpit project drawer reads it. */
  project_id?: string | null;
  runtime_name: string | null;
  runtime_type: string | null;
  runtime_enabled: boolean | null;
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

function serviceClient() {
  return createClient(PROJECT_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function bearer(req: Request): string | null {
  const h = req.headers.get("Authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m?.[1]?.trim() || null;
}

async function requireAdmin(
  req: Request,
): Promise<{ ok: true; userId: string } | { ok: false; res: Response }> {
  const token = bearer(req);
  if (!token) return { ok: false, res: json({ error: "missing_bearer" }, 401) };
  const userSb = createClient(PROJECT_URL, ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: u, error } = await userSb.auth.getUser();
  if (error || !u.user) return { ok: false, res: json({ error: "unauthorized" }, 401) };
  const admin = serviceClient();
  const { data: profile } = await admin
    .from("user_profiles")
    .select("is_admin")
    .eq("user_id", u.user.id)
    .limit(1)
    .maybeSingle();
  if (!profile?.is_admin) return { ok: false, res: json({ error: "admin_required" }, 403) };
  return { ok: true, userId: u.user.id };
}

function asJobBinds(data: unknown): JobBind[] {
  if (Array.isArray(data)) return data as JobBind[];
  if (typeof data === "string") {
    try {
      const parsed = JSON.parse(data);
      return Array.isArray(parsed) ? (parsed as JobBind[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

async function listJobBinds(
  sb: ReturnType<typeof serviceClient>,
  ownerUserId: string,
): Promise<JobBind[]> {
  const { data, error } = await sb.rpc("ops_routine_runtime_binds", {
    p_owner_user_id: ownerUserId,
  });
  if (error) throw new Error(error.message);
  return asJobBinds(data);
}

async function insertHeartbeatRun(
  sb: ReturnType<typeof serviceClient>,
  opts: {
    kind: "tick" | "manual" | "bootstrap" | "dispatch";
    ownerUserId: string;
    payload: Record<string, unknown>;
  },
): Promise<string | null> {
  const { data, error } = await sb.rpc("ops_heartbeat_run_insert", {
    p_kind: opts.kind,
    p_orchestrator_runtime: "ops-edge",
    p_agent_runtime_id: null,
    p_payload: opts.payload,
    p_owner_user_id: opts.ownerUserId,
  });
  if (error) {
    console.error("heartbeat_run_insert", error.message);
    return null;
  }
  return data as string;
}

async function mintRoutineOccurrence(
  sb: ReturnType<typeof serviceClient>,
  routineName: string,
  ownerUserId: string,
  now: Date,
  force: boolean,
): Promise<unknown> {
  const { data, error } = await sb.rpc("routine_mint_occurrence", {
    p_routine_name: routineName,
    p_now: now.toISOString(),
    p_owner: ownerUserId,
    p_force: force,
    p_limit: 50,
  });
  if (error) return { ok: false, error: error.message };
  return data ?? { ok: false, error: "mint_empty" };
}

/**
 * Ask one job's registered work probe whether it has anything to do.
 *
 * `public.ops_probe_<slug>()` RETURNS integer — the count of pending units (see
 * migration (earlier migration)). The function NAME comes from
 * ops.job_definitions.work_probe_fn, projected through ops_job_runtime_binds;
 * the DB CHECK (`^ops_probe_[a-z0-9_]+$`) plus that projection are the trust
 * boundary — the column can never hold raw SQL — and shouldProbe() re-checks the
 * shape before we get here.
 *
 * supabase-js's rpc() takes the function name as an ordinary string parameter
 * (`rpc<FnName extends string & keyof Schema["Functions"]>(fn: FnName, …)`; this
 * client is untyped, so Schema is `any` and `keyof any` widens to `string`), so a
 * dynamic name behaves exactly like the literal used in listJobBinds above.
 *
 * Never throws — any failure becomes a ProbeOutcome the caller's
 * classifyProbeOutcome() turns into "dispatch anyway", so a broken probe can
 * never starve a lane.
 */
async function runWorkProbe(
  sb: ReturnType<typeof serviceClient>,
  probeFn: string,
): Promise<ProbeOutcome> {
  try {
    const { data, error } = await sb.rpc(probeFn);
    if (error) return { ok: false, error: error.message };
    const count = typeof data === "string" ? Number(data) : data;
    return { ok: true, count: typeof count === "number" ? count : null };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Janitor sweep (2026-08-11 queue audit): close pre-minted job tickets that
 * nothing ever claimed. The pre-mint loop below mints a ticket WITH each wake,
 * but a wake the agent-side guard refuses (an out-of-window fire — see the
 * TICK_SLOTS guard-alignment note in cronSchedule.ts) or a dead wake (runtime
 * down, dispatch 5xx) leaves that ticket 'pending' with claimed_at NULL
 * forever — invisible to the reaper, which only sweeps claimed/running leases.
 * public.ops_sweep_unclaimed_preminted() (migration 20260811152500) closes any
 * such ticket older than 2 hours as status='skipped' (a reclaimable, non-
 * terminal status — a later legitimate dispatch of the same slot still takes
 * the row over via work_clock_in's CAS). Never throws — a broken sweep must
 * never block the tick.
 */
async function sweepUnclaimedPreminted(
  sb: ReturnType<typeof serviceClient>,
): Promise<{ swept: number; error: string | null }> {
  try {
    const { data, error } = await sb.rpc("ops_sweep_unclaimed_preminted");
    if (error) return { swept: 0, error: error.message };
    const n = typeof data === "string" ? Number(data) : data;
    return {
      swept: typeof n === "number" && Number.isFinite(n) ? n : 0,
      error: null,
    };
  } catch (e) {
    return { swept: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * T-14 Briefs rematch (T#######). Never throws — a rematch failure must not
 * block occurrence minting. See migration
 * (earlier migration).
 */
async function rematchBriefsT14(
  sb: ReturnType<typeof serviceClient>,
): Promise<Record<string, unknown>> {
  try {
    const { data, error } = await sb.rpc(
      "briefs_rematch_upcoming_calendar_events",
      { p_limit: 100 },
    );
    if (error) return { ok: false, error: error.message };
    if (data && typeof data === "object" && !Array.isArray(data)) {
      return data as Record<string, unknown>;
    }
    return { ok: true, result: data ?? null };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Briefs health escalation (T#######). Snapshots briefs_health_v and
 * escalates any of matched_but_no_brief / duplicate_live_event_id_count /
 * orphan_wiki_meeting_brief_count as a deduped cockpit_notifications row.
 * Never throws — an escalation failure must not block occurrence minting.
 * Called right after the T-14 rematch so a residual gap (post-rematch) is
 * what actually reaches the operator. See migration
 * (earlier migration).
 */
async function escalateBriefsHealth(
  sb: ReturnType<typeof serviceClient>,
): Promise<Record<string, unknown>> {
  try {
    const { data, error } = await sb.rpc("escalate_briefs_health");
    if (error) return { ok: false, error: error.message };
    if (data && typeof data === "object" && !Array.isArray(data)) {
      return data as Record<string, unknown>;
    }
    return { ok: true, result: data ?? null };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

type WakeConfig = {
  managed: boolean;
  enabled: boolean;
  owner: string;
  timezone: string;
  window: HourWindow | null;
};

/** Settings come from the database (public.agent_wake_config). No owner or an unreadable hour window stops the tick. */
async function loadConfig(sb: ReturnType<typeof serviceClient>): Promise<WakeConfig> {
  const { data, error } = await sb.rpc("agent_wake_config");
  if (error) throw new Error(error.message);
  const c = (data ?? {}) as Record<string, unknown>;
  if (typeof c.owner_user_id !== "string") {
    throw new Error("app_settings owner_user_id is not set. Run the setup command first.");
  }
  return {
    managed: c.managed === true,
    enabled: c.enabled === true,
    owner: c.owner_user_id,
    timezone: String(c.timezone ?? "UTC"),
    window: parseWindow(c.window as string | null),
  };
}

/** A self-hosted install. See installTick.ts. */
async function runInstall(
  sb: ReturnType<typeof serviceClient>,
  cfg: WakeConfig,
  trigger: "cron" | "manual",
): Promise<Response> {
  if (!cfg.enabled) return json({ ok: false, skipped: true, reason: "wakes_off" }, trigger === "manual" ? 409 : 200);
  const rpc = (fn: string, args?: Record<string, unknown>) => sb.rpc(fn, args);
  const result = trigger === "manual"
    ? await runInstallNow(rpc, await listJobBinds(sb, cfg.owner), cfg.owner)
    : await runInstallTick(rpc, cfg);
  const failed = Object.keys(result.failed).length;
  if (result.ran.length || failed || result.deferred_sent || trigger === "manual") {
    await insertHeartbeatRun(sb, {
      kind: trigger === "manual" ? "manual" : "tick",
      ownerUserId: cfg.owner,
      payload: { trigger, mode: "install", routines_minted: result.ran.length, ...result },
    });
  }
  return json({ ok: true, mode: "install", ...result });
}

/**
 * Mint todo occurrence tasks for due scheduled routines. Does not wake a
 * runtime — trg_tasks_dispatch_on_todo does (the operator 2026-08-20).
 */
async function runTick(opts: {
  trigger: "cron" | "manual";
  skipTz: boolean;
  /** When true (run_now), ignore per-routine cron (still requires tick ON). */
  ignoreCronDue: boolean;
  ownerUserId: string;
  config: WakeConfig;
}): Promise<Response> {
  const sb = serviceClient();
  const now = new Date();
  const { hour, minute, dow } = zonedParts(now, opts.config.window?.timezone ?? opts.config.timezone);
  const wall = { hour, minute, dow };
  const slotLabel = `${wall.dow}:${String(wall.hour).padStart(2, "0")}`;
  const kind = opts.trigger === "manual" ? "manual" : "tick";

  if (!opts.skipTz && !windowOpen(opts.config.window, now)) {
    await insertHeartbeatRun(sb, {
      kind,
      ownerUserId: opts.ownerUserId,
      payload: {
        trigger: opts.trigger,
        slot_label: slotLabel,
        skipped_reason: "outside_tick_grid",
        wall,
        mode: "mint_occurrence",
        routines_considered: 0,
        routines_minted: 0,
        jobs_considered: 0,
        jobs_dispatched: 0,
        jobs_skipped_unbound: 0,
        jobs_skipped_not_due: 0,
        dispatch_results: [],
      },
    });
    return json({ ok: true, skipped: true, reason: "outside_tick_grid", slot: slotLabel, wall });
  }

  // Janitor reconciliation (2026-08-11): close unclaimed pre-minted job
  // tickets (>2h pending, never claimed) before this tick mints new ones.
  // Covers guard-refused slots and dead wakes; see sweepUnclaimedPreminted.
  const sweep = await sweepUnclaimedPreminted(sb);

  // T-14 Briefs rematch (T####### / 2026-09-04): recurring calendar_event
  // rows are often pre-inserted months ahead, so the instant INSERT mint
  // (trg_activities_mint_meeting_lane_tasks → brief-from-calendar) misses
  // them when occurred_at is still >14d out. Instant routines are skipped
  // by this tick (jobs_skipped_instant), and briefs-reschedule stays off
  // (agent /briefs file sweep ≠ mint). Re-apply the workflow for rows that
  // now sit inside the template window. Idempotent via client_key.
  const briefsRematch = await rematchBriefsT14(sb);

  // T#######: escalate any residual gap AFTER the rematch has had a chance
  // to self-heal it — matched_but_no_brief, a duplicate live event_id, or a
  // new orphan wiki_meeting_brief activity. Deduped 24h per source_path.
  const briefsHealth = await escalateBriefsHealth(sb);

  // Bind many routines → mint one todo each. Edge does not wake a runtime;
  // trg_tasks_dispatch_on_todo wakes the desk-pickup (the operator 2026-08-20).
  let jobs: JobBind[];
  try {
    jobs = await listJobBinds(sb, opts.ownerUserId);
  } catch (e) {
    return json({
      error: "list_routines_failed",
      detail: e instanceof Error ? e.message : String(e),
    }, 500);
  }

  const enabled = jobs.filter((j) => j.enabled);
  let unbound = 0;
  let notDue = 0;
  let instantSkipped = 0;
  let rpcFired = 0;
  let rpcSkipped = 0;
  const rpcResults: Array<Record<string, unknown>> = [];
  const wakeCandidates: JobBind[] = [];
  /** W4 §F.6 / B4: `rpc:task_scheduled_fire:<uuid>` — in-process, no runtime wake. */
  const RPC_FIRE_RE =
    /^rpc:task_scheduled_fire:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

  for (const j of enabled) {
    // trigger_mode gate (the operator, 2026-08-05): the tick reviews ONLY 'scheduled'
    // routines. 'instant' rows are event-driven — their producers mint a desk
    // todo (routine_mint_event_task); trg_tasks_dispatch_on_todo wakes them.
    // Waking them from the tick both duplicates that path and mints a
    // meaningless daily slot ticket. This check is
    // FIRST — before bound/cron — and deliberately applies to run_now too: an
    // event job with no unit behind it has nothing to run. Null (pre-migration
    // DB) falls through as 'scheduled', preserving old behavior.
    if (j.trigger_mode === "instant") {
      instantSkipped += 1;
      continue;
    }

    // W4 B4: rpc: scheduled-task fire MUST run before the unbound skip —
    // these jobs intentionally have primary_runtime_id=NULL and would otherwise
    // be counted as unbound / skipped with no_runtime_to_wake.
    const rpcMatch = RPC_FIRE_RE.exec((j.command ?? "").trim());
    if (rpcMatch) {
      if (!opts.ignoreCronDue && !cronDueNow(j.schedule_cron)) {
        notDue += 1;
        continue;
      }
      if (j.primary_runtime_id) {
        // Misconfigured: rpc: prefix + non-null runtime — refuse + escalate.
        rpcSkipped += 1;
        try {
          await sb.rpc("escalate_scheduled_task_event", {
            p_source_path: `task_scheduled_fire:misconfig_job:${j.name}`,
            p_title: "Scheduled rpc: job has non-null primary_runtime_id",
            p_body:
              `Job ${j.name} command is rpc:task_scheduled_fire but primary_runtime_id=${j.primary_runtime_id}. Refused (DoD-W4-FIRE-007).`,
            p_severity: "warn",
          });
        } catch (e) {
          console.error("escalate_scheduled_task_event", e);
        }
        rpcResults.push({
          job: j.name,
          ok: false,
          reason: "misconfigured_runtime",
        });
        continue;
      }
      const taskId = rpcMatch[1]!;
      try {
        const { data, error } = await sb.rpc("task_scheduled_fire", {
          p_task_id: taskId,
        });
        if (error) {
          rpcSkipped += 1;
          rpcResults.push({ job: j.name, ok: false, error: error.message });
          try {
            await sb.rpc("escalate_scheduled_task_event", {
              p_source_path: `task_scheduled_fire:${taskId}`,
              p_title: "Scheduled task fire RPC error",
              p_body: error.message,
              p_severity: "warn",
            });
          } catch (e) {
            console.error("escalate_scheduled_task_event", e);
          }
        } else {
          rpcFired += 1;
          rpcResults.push({ job: j.name, ok: true, result: data });
        }
      } catch (e) {
        rpcSkipped += 1;
        const msg = e instanceof Error ? e.message : String(e);
        rpcResults.push({ job: j.name, ok: false, error: msg });
      }
      continue; // never wake a runtime for rpc: jobs
    }

    const bound = Boolean(j.primary_runtime_id) && j.runtime_enabled === true;
    if (!bound) {
      unbound += 1;
      continue;
    }
    if (!opts.ignoreCronDue && !cronDueNow(j.schedule_cron)) {
      notDue += 1;
      continue;
    }
    wakeCandidates.push(j);
  }

  // Work-probe gate (the operator, 2026-08-05: "I want to stop jobs from being triggered
  // that have no work"; migration 20260806134346). A job may register a
  // work_probe_fn — a cheap SQL count of its pending units. This runs AFTER the
  // cron-due filter and BEFORE the pre-mint below, deliberately: a probed-empty
  // slot is skipped without ever minting a ticket, so skipped slots leave no
  // ticket litter. Jobs with NO probe (the overwhelming majority) are never
  // probed and behave byte-identically to before — their work IS the check.
  // A probe that errors or returns a non-integer DEGRADES to dispatch: a broken
  // probe must never starve a lane (same philosophy as the spawn-failure
  // degrade below).
  const probeSkips: Array<{ job: string; probe: string; count: number | null }> = [];
  const probeErrors: Array<{ job: string; probe: string; error: string }> = [];
  const probeCounts: Record<string, number> = {};
  const probedCandidates: JobBind[] = [];
  for (const j of wakeCandidates) {
    if (!shouldProbe(j.work_probe_fn)) {
      probedCandidates.push(j);
      continue;
    }
    const probeFn = j.work_probe_fn as string;
    const classified = classifyProbeOutcome(await runWorkProbe(sb, probeFn));
    if (classified.probe_error) {
      probeErrors.push({ job: j.name, probe: probeFn, error: classified.probe_error });
    }
    if (classified.probe_skip) {
      probeSkips.push({ job: j.name, probe: probeFn, count: classified.count });
      continue;
    }
    if (typeof classified.count === "number") probeCounts[j.name] = classified.count;
    probedCandidates.push(j);
  }

  // Scheduled path mints a todo task. No dispatchRuntimeWake (the operator 2026-08-20).
  const mintErrors: Array<{ routine: string; error: string }> = [];
  const mintResults: Array<Record<string, unknown>> = [];
  let tasksMinted = 0;
  let alreadyMinted = 0;
  for (const j of probedCandidates) {
    let raw: unknown;
    try {
      raw = await mintRoutineOccurrence(sb, j.name, opts.ownerUserId, now, false);
    } catch (e) {
      mintErrors.push({
        routine: j.name,
        error: e instanceof Error ? e.message : String(e),
      });
      continue;
    }
    const classified = classifyMintOutcome(raw);
    if (classified.error && !classified.skip) {
      mintErrors.push({ routine: j.name, error: classified.error });
    }
    if (classified.minted > 0) tasksMinted += classified.minted;
    else alreadyMinted += 1;
    mintResults.push({
      routine: j.name,
      minted: classified.minted,
      reason: classified.reason,
    });
  }

  // Note: a poll-based "task-drain wake" pass used to live here (the
  // ops_task_drain_candidates RPC + a dispatch loop) — retired 2026-08-01,
  // see (internal design doc) The
  // event-driven trg_tasks_dispatch_on_todo trigger (migration
  // 20260731180000) now covers the happy path with no repeat-wake risk; the
  // "Refire agent" button (task 896161b4) covers the manual-retry failure
  // path. The SQL RPC (ops_task_drain_candidates) and its migration are left
  // in place, just no longer called from here.
  await insertHeartbeatRun(sb, {
    kind,
    ownerUserId: opts.ownerUserId,
    payload: {
      trigger: opts.trigger,
      slot_label: slotLabel,
      wall,
      mode: "mint_occurrence",
      routines_considered: enabled.length,
      routines_eligible: wakeCandidates.length,
      routines_minted: tasksMinted,
      routines_skipped_unbound: unbound,
      jobs_considered: enabled.length,
      jobs_eligible: wakeCandidates.length,
      jobs_skipped_no_work: probeSkips.length,
      probe_skips: probeSkips,
      probe_counts: probeCounts,
      probe_errors: probeErrors,
      jobs_skipped_instant: instantSkipped,
      mint_errors: mintErrors,
      mint_results: mintResults,
      already_minted: alreadyMinted,
      preminted_swept: sweep.swept,
      premint_sweep_error: sweep.error,
      briefs_t14_rematch: briefsRematch,
      briefs_health: briefsHealth,
      jobs_dispatched: 0,
      jobs_skipped_unbound: unbound,
      jobs_skipped_not_due: notDue,
      jobs_rpc_fired: rpcFired,
      jobs_rpc_skipped: rpcSkipped,
      rpc_results: rpcResults,
    },
  });

  return json({
    ok: true,
    mode: "mint_occurrence",
    slot: slotLabel,
    wall,
    considered: enabled.length,
    eligible: wakeCandidates.length,
    skipped_no_work: probeSkips.length,
    probe_skips: probeSkips,
    probe_counts: probeCounts,
    probe_errors: probeErrors,
    skipped_instant: instantSkipped,
    routines_minted: tasksMinted,
    already_minted: alreadyMinted,
    mint_errors: mintErrors,
    mint_results: mintResults,
    preminted_swept: sweep.swept,
    premint_sweep_error: sweep.error,
    briefs_t14_rematch: briefsRematch,
    briefs_health: briefsHealth,
    rpc_fired: rpcFired,
    rpc_skipped: rpcSkipped,
    rpc_results: rpcResults,
    unbound,
    not_due: notDue,
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  let body: { action?: string; owner_user_id?: string } = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const action = (body.action ?? "tick").trim();

  if (action === "bootstrap") {
    const auth = await requireAdmin(req);
    if (!auth.ok) return auth.res;
    const sb = serviceClient();
    const { data, error } = await sb.rpc("ops_heartbeat_bootstrap");
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true, bootstrap: data });
  }

  if (action === "run_now" || action === "tick") {
    const manual = action === "run_now";
    // tick: machine callers only (pg_cron via util.invoke_edge_function sends
    // x-cron-secret). Its owner is never taken from the request body.
    const auth = manual ? await requireAdmin(req) : await requireCronOrService(req);
    if (!auth.ok) return auth.res;
    try {
      const sb = serviceClient();
      const config = await loadConfig(sb);
      if (config.managed) return await runInstall(sb, config, manual ? "manual" : "cron");
      return await runTick({
        trigger: manual ? "manual" : "cron",
        skipTz: manual,
        ignoreCronDue: manual,
        ownerUserId: (manual && body.owner_user_id?.trim()) || config.owner,
        config,
      });
    } catch (e) {
      return json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 500);
    }
  }

  return json({ error: "unknown_action", action }, 400);
});
