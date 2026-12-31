/**
 * Pure decision logic for the universal work-ticket pre-mint (2026-08-04 —
 * task 00000000-0000-4000-a000-4169bb51da89, "Pre-mint work items in
 * ops-heartbeat before every dispatch").
 *
 * ops-heartbeat calls public.ops_spawn_job_work_item (SQL, see
 * supabase/migrations/(earlier migration)) once per
 * eligible job before dispatch. That RPC call itself is not pure (it's a
 * network round-trip to Postgres), but the DECISION of what to do with its
 * result — dispatch with a ticket, skip as a terminal no-op, or degrade and
 * dispatch WITHOUT a ticket on RPC failure — is pure and belongs in its own
 * side-effect-free module, same convention as ./cronSchedule.ts and
 * ../ops-dispatch/wakeText.ts, so it can be unit-tested under plain Node
 * without mocking a Supabase client.
 */

/** Shape of public.ops_spawn_job_work_item's jsonb return, as read by the caller. */
export type SpawnOutcome = {
  ok: boolean;
  work_item_id?: string | null;
  should_wake?: boolean;
  error?: string | null;
};

export type SpawnClassification = {
  /** Should this job still be dispatched (woken) this tick? */
  dispatch: boolean;
  /** The ticket id to carry in the wake, if one was minted/reclaimed. */
  work_item_id: string | null;
  /** True only for the should_wake=false / terminal 'done' slot no-op path. */
  terminal_skip: boolean;
  /** Non-null only when the spawn RPC itself failed (network error, or the
   *  RPC's own ok:false, e.g. job_not_found/race_lost). Verbatim error text. */
  spawn_error: string | null;
};

/**
 * Classify a single job's ops_spawn_job_work_item outcome into a dispatch
 * decision. Three paths (mirrors the RPC's own contract, see the migration's
 * header comment "Retry model"):
 *
 *  1. RPC failed outright (network throw, or returned ok:false) — DEGRADE:
 *     dispatch the job anyway, without a ticket (current pre-pre-mint
 *     behavior), and surface the error. Never let one job's spawn failure
 *     block the whole tick.
 *  2. RPC returned ok:true, should_wake:false — the occurrence slot already
 *     ran to a terminal 'done' state. This is an explicit NO-OP: do not
 *     dispatch, do not re-claim a closed ticket.
 *  3. RPC returned ok:true, should_wake:true (freshly spawned, or an existing
 *     reclaimable/stale slot) — dispatch, carrying the ticket id.
 */
export function classifySpawnOutcome(
  outcome: SpawnOutcome | null | undefined,
): SpawnClassification {
  if (!outcome || outcome.ok !== true) {
    return {
      dispatch: true,
      work_item_id: null,
      terminal_skip: false,
      spawn_error: outcome?.error ?? "spawn_rpc_failed",
    };
  }
  if (outcome.should_wake === false) {
    return {
      dispatch: false,
      work_item_id: outcome.work_item_id ?? null,
      terminal_skip: true,
      spawn_error: null,
    };
  }
  return {
    dispatch: true,
    work_item_id: outcome.work_item_id ?? null,
    terminal_skip: false,
    spawn_error: null,
  };
}
