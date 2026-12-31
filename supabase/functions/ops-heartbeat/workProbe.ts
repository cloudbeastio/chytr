/**
 * Pure decision logic for the work-probe gate (2026-08-06 — task
 * 00000000-0000-4000-a000-b60f52440bf5, "Work-probe gate: skip dispatch for
 * scheduled jobs with zero pending work"; the operator, 2026-08-05: "I want to stop jobs
 * from being triggered that have no work").
 *
 * ops-heartbeat calls a job's registered `public.ops_probe_<slug>()` (see
 * supabase/migrations/(earlier migration)) once per cron-due
 * candidate, BEFORE ops_spawn_job_work_item mints its ticket. That RPC call is
 * not pure (a network round-trip to Postgres), but the DECISION of what to do
 * with its result — skip the slot, dispatch with a count, or degrade and
 * dispatch on a broken probe — is pure and belongs in its own side-effect-free
 * module, same convention as ./cronSchedule.ts and ./workItemSpawn.ts, so it can
 * be unit-tested under plain Node without mocking a Supabase client.
 */

/** Shape of a public.ops_probe_*() call's outcome, as read by the caller. */
export type ProbeOutcome = {
  ok: boolean;
  /** The probe's integer return — the count of pending units. */
  count?: number | null;
  /** Verbatim error text when the RPC failed (network throw or PostgREST error). */
  error?: string | null;
};

export type ProbeClassification = {
  /** Should this job still be minted + dispatched (woken) this tick? */
  dispatch: boolean;
  /** The pending-unit count, when the probe returned a usable one. */
  count: number | null;
  /** True only on the probed-empty path (count === 0) — the whole point. */
  probe_skip: boolean;
  /** Non-null only when the probe could not be trusted. Verbatim where possible. */
  probe_error: string | null;
};

/** The same shape the DB CHECK constraint enforces on work_probe_fn. */
const PROBE_NAME = /^ops_probe_[a-z0-9_]+$/;

/**
 * Is this job probe-gated at all?
 *
 * Returns false for the overwhelmingly common NULL case — the job is
 * UNCONDITIONAL: it always fires when due because its work IS the check
 * (briefs-reschedule cannot know a calendar moved without sweeping it). The
 * caller must not call any RPC for those jobs.
 *
 * Also returns false for a name that does not match the probe-name shape.
 * job_definitions is UI-writable and the DB CHECK is the real trust boundary;
 * this is cheap defense in depth so a malformed name can never reach sb.rpc().
 * Degrading an unrecognizable name to "unprobed" dispatches the job — the safe
 * direction, consistent with every other failure path here.
 */
export function shouldProbe(fn: string | null | undefined): boolean {
  return typeof fn === "string" && PROBE_NAME.test(fn);
}

/**
 * Classify one job's probe outcome into a dispatch decision. Three paths:
 *
 *  1. The probe could not be trusted — RPC threw, returned an error, or handed
 *     back a non-numeric/null value where an integer was contracted. DEGRADE:
 *     dispatch the job anyway (treat as has-work) and surface the error. A
 *     broken probe must NEVER starve a lane — same philosophy as the
 *     spawn-failure degrade in ./workItemSpawn.ts.
 *  2. count === 0 (or negative, which no correct probe returns) — there is
 *     genuinely nothing to do: SKIP. No ticket is minted, no agent is woken.
 *  3. count > 0 — dispatch exactly as today, carrying the count for the payload.
 */
export function classifyProbeOutcome(
  outcome: ProbeOutcome | null | undefined,
): ProbeClassification {
  if (!outcome || outcome.ok !== true) {
    return {
      dispatch: true,
      count: null,
      probe_skip: false,
      probe_error: outcome?.error ?? "probe_rpc_failed",
    };
  }
  const raw = outcome.count;
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return {
      dispatch: true,
      count: null,
      probe_skip: false,
      probe_error: "probe_returned_non_numeric",
    };
  }
  if (raw <= 0) {
    return { dispatch: false, count: raw, probe_skip: true, probe_error: null };
  }
  return { dispatch: true, count: raw, probe_skip: false, probe_error: null };
}
