/**
 * The tick of a self-hosted install (T#######). Our own fleet uses runTick in index.ts.
 *
 * Every scheduled routine carries its next run (ops.routines.next_due_at). The minute job calls this
 * only when something is due. For each routine: claim the run (one caller wins, and the next run is
 * already set), run it, record how it went. A run that never got recorded, came too late or failed
 * becomes one card (public.routine_missed_runs_check).
 */
import { type HourWindow, nextDue } from "./cronSchedule.ts";
import { classifyMintOutcome } from "./routineMint.ts";

export type InstallRoutine = { name: string; command: string | null; schedule_cron: string; next_due_at: string | null };
// deno-lint-ignore no-explicit-any
type Rpc = (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }>;

/** A run this much late is reported as missed instead of started: a 9:00 job should not start at 17:00. */
export const LATE_LIMIT_MS = 60 * 60_000;
const RPC_FIRE = /^rpc:task_scheduled_fire:([0-9a-f-]{36})$/i;

const REASONS: Record<string, string> = {
  project_required: "The routine has no project. Choose one on the Routines screen.",
  unbound: "The routine has no agent. Choose one on the Routines screen.",
  routine_disabled: "The routine was switched off.",
  tick_off: "Agent wake-ups are off.",
  schedule_disabled: "The schedule was switched off.",
  project_not_active: "Its project is not active.",
  no_job_name: "The schedule is not set up. Switch it off and on again.",
  job_disabled_or_missing: "The schedule is not set up. Switch it off and on again.",
};
const why = (r: unknown) => REASONS[String(r)] ?? String(r || "The run failed.").slice(0, 400);

/** Run one routine now. Null when it worked, else the reason for the person. */
export async function runRoutine(rpc: Rpc, r: Pick<InstallRoutine, "name" | "command">, at: Date, owner: string): Promise<string | null> {
  try {
    const fire = RPC_FIRE.exec((r.command ?? "").trim());
    if (fire) {
      const { data, error } = await rpc("task_scheduled_fire", { p_task_id: fire[1] });
      if (error) return why(error.message);
      return data?.ok === true ? null : why(data?.reason ?? data?.error);
    }
    const { data, error } = await rpc("routine_mint_occurrence", {
      p_routine_name: r.name, p_now: at.toISOString(), p_owner: owner, p_force: false, p_limit: 50,
    });
    if (error) return why(error.message);
    const m = classifyMintOutcome(data);
    return m.minted > 0 || data?.reason === "already_minted" ? null : why(m.error ?? m.reason);
  } catch (e) {
    return why(e instanceof Error ? e.message : String(e));
  }
}

export async function runInstallTick(
  rpc: Rpc,
  cfg: { timezone: string; window: HourWindow | null; owner: string },
  now = new Date(),
): Promise<{ ran: string[]; failed: Record<string, string>; deferred_sent: number }> {
  const need = async (fn: string, args?: Record<string, unknown>) => {
    const { data, error } = await rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.message}`);
    return data;
  };
  const ran: string[] = [];
  const failed: Record<string, string> = {};
  const due = (await need("routine_runs_due", { p_now: now.toISOString() }) ?? []) as InstallRoutine[];
  for (const r of due) {
    const next = nextDue(r.schedule_cron, now, cfg.timezone, cfg.window);
    const claimed = await need("routine_run_claim", {
      p_name: r.name, p_due_at: r.next_due_at, p_next_due_at: next?.toISOString() ?? null,
    });
    if (claimed !== true) continue;
    let error: string | null = null;
    if (r.next_due_at === null) {
      // First look at this routine: its next run is now known. Nothing runs.
      if (next) continue;
      error = `The schedule "${r.schedule_cron}" never comes up inside the allowed hours.`;
    } else if (now.getTime() - Date.parse(r.next_due_at) > LATE_LIMIT_MS) {
      error = "The scheduler was not running at that time.";
    } else {
      error = await runRoutine(rpc, r, new Date(r.next_due_at), cfg.owner);
    }
    if (error) failed[r.name] = error;
    else ran.push(r.name);
    await need("routine_run_finish", {
      p_name: r.name, p_due_at: r.next_due_at ?? now.toISOString(), p_ok: !error, p_error: error,
    });
  }
  const deferred_sent = Number(await need("agent_wakes_send_deferred")) || 0;
  return { ran, failed, deferred_sent };
}

/** "Run tick now": every enabled scheduled routine once. The schedule itself does not move. */
export async function runInstallNow(rpc: Rpc, routines: { name: string; enabled: boolean; trigger_mode: string | null; command: string | null }[], owner: string, now = new Date()) {
  const ran: string[] = [];
  const failed: Record<string, string> = {};
  for (const r of routines.filter((x) => x.enabled && x.trigger_mode === "scheduled")) {
    const error = await runRoutine(rpc, r, now, owner);
    if (error) failed[r.name] = error;
    else ran.push(r.name);
  }
  return { ran, failed, deferred_sent: 0 };
}
