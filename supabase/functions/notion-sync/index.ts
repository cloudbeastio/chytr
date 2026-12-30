import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { finishRoutineRun, getRoutineConfig, startRoutineRun } from "../_shared/routineRun.ts";
import { type PollOptions, runMeetingPoll } from "../_shared/notionMeetingPoll.ts";
import { type ListSyncOptions, runMeetingListCompare } from "../_shared/notionMeetingListSync.ts";
import { MeetingSyncConfigError, requireInstallOwner } from "../_shared/notionMeetingDatabase.ts";
import { _clearIntegrationSecretCache } from "../_shared/integrationSecret.ts";
import { requireCronServiceOrAdmin } from "../_shared/cronAuth.ts";

// notion-sync = the readiness-gated Notion Meeting Notes sync (DB-SoT meeting
// lane). See (internal design doc)
//
// T####### (2026-12-24): the default strategy is the LIST COMPARE — every Notion
// note with a Summary minus the pages already in activities is saved; saving
// creates no task (public.meeting_extract_drain mints extraction tasks at a capped
// rate). The old last_edited_time window poll stays reachable with
// {"mode": "window"} for one release. Design:
// (internal design doc)
//
// PAUSED by default: the pg_cron entry (jobid 30) is active=false, and the sync
// runs DRY (dry_run defaults true) so a manual invocation writes NOTHING to
// activities. Un-pause is the operator's call (T#######): dry run first, record
// would_save, then {"dry_run": false} and activate cron.
//
// T#######: a dry run also works while the routine is off. It is the check a person
// sees before turning the sync on, and public._background_job_set requires one.
// Anything the setup is missing answers 409 {ok:false, error, message} and is
// recorded as a failed run; a note that could not be saved answers 500.

const ROUTINE_SLUG = "notion-sync";

function svc(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("missing env");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { "X-Client-Info": "notion-sync" } },
  });
}

function j(obj: unknown, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function boolEnv(name: string): boolean | undefined {
  const v = Deno.env.get(name);
  if (v == null) return undefined;
  return v === "1" || v.toLowerCase() === "true";
}

function numEnv(name: string): number | undefined {
  const v = Deno.env.get(name);
  if (v == null) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function failure(saveErrors: number, errors: string[]): string {
  const why = errors.find((e) => /^(save|refresh|upsert|blocks) /.test(e)) ?? errors[0];
  const first = why ? ` First error: ${why.slice(0, 300)}` : "";
  return saveErrors > 0 ? `${saveErrors} meeting note(s) were not saved.${first}` : `The sync did not finish.${first}`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  // The body can un-pause the poll (dry_run/dispatch) and point it at another
  // Notion DB, so the caller must be the cron, the service role, or an admin.
  const auth = await requireCronServiceOrAdmin(req);
  if (!auth.ok) return auth.res;
  const sb = svc();
  let runId: number | null = null;

  // Request body overrides env, which overrides the safe defaults. This is how
  // the operator un-pauses (POST {"dry_run": false, "dispatch": true}) or how a Phase-0
  // test forces a live run for a bounded window.
  let body: Record<string, unknown> = {};
  try {
    body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
  } catch {
    body = {};
  }

  try {
    const dryRun = (body.dry_run as boolean | undefined) ?? boolEnv("MEETING_POLL_DRY_RUN") ?? true;
    const cfg = await getRoutineConfig(sb, ROUTINE_SLUG);
    if (!cfg?.enabled && dryRun === false) {
      return j({
        skipped: true,
        reason: "disabled",
        message: "Meeting sync is off. Turn on the notion-sync-poll job under Queues.",
      });
    }

    // A check run just after the key or database was changed has to read the new value.
    _clearIntegrationSecretCache();

    const mode = (body.mode as string | undefined) ?? Deno.env.get("MEETING_POLL_MODE") ?? "list_compare";

    if (mode === "list_compare") {
      const lopts: ListSyncOptions = {
        dryRun,
        settleMinutes: (body.settle_minutes as number | undefined) ?? numEnv("MEETING_POLL_SETTLE_MINUTES"),
        maxSavePerTick: (body.max_save_per_tick as number | undefined) ?? numEnv("MEETING_POLL_MAX_SAVE_PER_TICK"),
        timeBudgetMs: (body.time_budget_ms as number | undefined) ?? numEnv("MEETING_POLL_TIME_BUDGET_MS"),
        fetchBody: (body.fetch_body as boolean | undefined) ?? boolEnv("MEETING_POLL_FETCH_BODY"),
        blockVersion: (body.block_version as string | undefined) ?? Deno.env.get("NOTION_MEETING_BLOCK_VERSION") ?? undefined,
        dbId: body.db_id as string | undefined,
      };
      runId = await startRoutineRun(sb, ROUTINE_SLUG, { poll: true, mode, opts: lopts });
      await requireInstallOwner(sb);
      const report = await runMeetingListCompare(sb, lopts);
      const { would_save, ...rest } = report;
      await finishRoutineRun(sb, runId, {
        status: report.ok ? "success" : "error",
        work_units: report.saved,
        summary: JSON.stringify({ ...rest, would_save_count: would_save.length, errors: report.errors.slice(0, 5) }),
        error: report.ok ? null : failure(report.save_errors, report.errors),
        metadataMerge: { report },
      });
      return report.ok
        ? j({ ok: true, run_id: runId, report })
        : j({ ok: false, error: "sync_failed", message: failure(report.save_errors, report.errors), run_id: runId, report }, 500);
    }

    const opts: PollOptions = {
      dryRun,
      dispatch: (body.dispatch as boolean | undefined) ?? boolEnv("MEETING_POLL_DISPATCH") ?? false,
      settleMinutes: (body.settle_minutes as number | undefined) ?? numEnv("MEETING_POLL_SETTLE_MINUTES"),
      lookbackHours: (body.lookback_hours as number | undefined) ?? numEnv("MEETING_POLL_LOOKBACK_HOURS"),
      dbId: body.db_id as string | undefined,
      maxDispatch: (body.max_dispatch as number | undefined) ?? numEnv("MEETING_POLL_MAX_DISPATCH"),
      maxAgeHours: (body.max_age_hours as number | undefined) ?? numEnv("MEETING_POLL_MAX_AGE_HOURS"),
      backfill: body.backfill === true,
      timeBudgetMs: (body.time_budget_ms as number | undefined) ?? numEnv("MEETING_POLL_TIME_BUDGET_MS"),
    };

    runId = await startRoutineRun(sb, ROUTINE_SLUG, { poll: true, mode: "window", opts });

    // Legacy window poll (body {"mode":"window"} only). Upsert only; saving
    // creates no task since T#######.
    await requireInstallOwner(sb);
    const report = await runMeetingPoll(sb, opts);

    await finishRoutineRun(sb, runId, {
      status: report.ok ? "success" : "error",
      work_units: report.upserted,
      summary: JSON.stringify({
        mode: report.mode,
        scanned: report.scanned,
        ready: report.ready,
        unready: report.unready,
        upserted: report.upserted,
        already_present: report.already_present,
        duplicates: report.duplicates,
        unchanged: report.unchanged,
        baselined: report.baselined,
        content_changed: report.content_changed,
        partial: report.partial,
        processed: report.processed,
        errors: report.errors.slice(0, 5),
      }),
      metadataMerge: { report },
    });

    return j({ ok: report.ok, run_id: runId, report }, report.ok ? 200 : 500);
  } catch (e) {
    if (runId != null) {
      try {
        await finishRoutineRun(sb, runId, {
          status: "error",
          error: e instanceof Error ? e.message : String(e),
        });
      } catch {
        /* ignore */
      }
    }
    if (e instanceof MeetingSyncConfigError) {
      return j({ ok: false, error: e.code, message: e.message, run_id: runId }, 409);
    }
    // Detail (incl. stack) goes to the function log only — never the wire.
    console.error(JSON.stringify({
      evt: "notion_sync_fail",
      run_id: runId,
      error: e instanceof Error ? (e.stack ?? e.message) : String(e),
    }));
    return j({ ok: false, error: "notion_sync_failed", run_id: runId }, 500);
  }
});
