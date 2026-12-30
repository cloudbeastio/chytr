/**
 * Job Control Surface (v1) — client/server helpers over the admin-gated ops job
 * control RPCs (migration (earlier migration)). Kept separate from
 * cbmain.ts to limit churn on the core seam, same as cbmainOps.ts.
 *
 *   Plane A — ops.routines.enabled  (agent-fleet routines; bare toggle)
 *   Plane B — cron.job.active               (pg_cron workers; allowlist-guarded)
 *
 * All control RPCs are SECURITY DEFINER + is_admin()-gated; a non-admin session JWT
 * gets an "admin only" error. Each write (enable / upsert / delete / cron toggle)
 * logs one mcp_audit_log row.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

type Sb = SupabaseClient;

function errMsg(error: { message?: string } | null, fallback: string): string {
  return error?.message || fallback;
}

/** Plane A — an ops.routines row + runtime binding + last dispatch. */
export type OpsJobA = {
  name: string;
  enabled: boolean;
  command: string | null;
  schedule_cron: string | null;
  trigger_mode: string | null;
  prompt: string | null;
  branch: string | null;
  lease_ttl_minutes: number | null;
  timeout_minutes: number | null;
  max_concurrency: number | null;
  work_probe_fn: string | null;
  task_defaults: Record<string, unknown> | null;
  project_id: string | null;
  project_name: string | null;
  project_kind: string | null;
  project_classification: string | null;
  primary_runtime_id: string | null;
  alt_runtime_id: string | null;
  runtime_name: string | null;
  runtime_enabled: boolean | null;
  /** enabled AND bound to an enabled runtime — i.e. actually dispatchable. */
  bound: boolean;
  last_run_status: string | null;
  last_run_at: string | null;
  updated_at: string | null;
};

/** Plane B — a cron.job row + last run + (for the queue drainers) pgmq backlog. */
export type OpsJobB = {
  jobid: number;
  jobname: string;
  active: boolean;
  schedule: string;
  command: string;
  last_status: string | null;
  last_run_at: string | null;
  last_success_at: string | null;
  queue_name: string | null;
  queue_depth: number | null;
  queue_oldest_age_sec: number | null;
  /** whether the UI may toggle this job (server allowlist). */
  allowlisted: boolean;
  /** whether a toggle must be confirm-gated (core drainers + master tick). */
  confirm: boolean;
};

export type MasterTickStatus =
  | "off"
  | "idle_outside_window"
  | "unbound"
  | "dispatching"
  | "in_window_idle";

/** Master tick — derived from ACTUAL DISPATCH, not the pg_cron flag alone. */
export type MasterTick = {
  cron_active: boolean;
  status: MasterTickStatus;
  last_tick_at: string | null;
  last_skipped_reason: string | null;
  jobs_dispatched: number;
  jobs_skipped_unbound: number;
  jobs_considered: number;
  last_job_dispatch_at: string | null;
};

export type OpsJobsData = {
  plane_a: OpsJobA[];
  plane_b: OpsJobB[];
  master_tick: MasterTick;
};

/** Master-tick status → display label, tone, and one-line explanation. Shared by the
 *  control surface (/queue) and the read-only tile (/health). */
export const MASTER_STATUS_META: Record<
  MasterTickStatus,
  { label: string; kind: "good" | "warn" | "crit"; hint: string }
> = {
  dispatching: {
    label: "Dispatching",
    kind: "good",
    hint: "Tick is on, in window, and waking runtimes.",
  },
  in_window_idle: {
    label: "On · idle",
    kind: "good",
    hint: "Tick is on and in window; no job was due on the last tick.",
  },
  idle_outside_window: {
    label: "Idle · outside window",
    kind: "warn",
    hint: "Tick is on but the last fire was outside the business-hours grid; work rolls to the next in-window tick.",
  },
  unbound: {
    label: "On · nothing bound",
    kind: "crit",
    hint: "Tick fired but every enabled job is unbound (no enabled runtime) — nothing is actually dispatching.",
  },
  off: {
    label: "OFF",
    kind: "crit",
    hint: "The master tick (ops-heartbeat-tick) is off — no scheduled routine can mint.",
  },
};

/** Age of an ISO timestamp, coarse (e.g. "18h", "3d", "—"). */
export function fmtAge(iso: string | null | undefined): string {
  if (!iso) return "—";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "—";
  return fmtSecondsAge(Math.round((Date.now() - then) / 1000));
}

/** Coarse duration from seconds (e.g. "45s", "12m", "18h", "3d"). */
export function fmtSecondsAge(sec: number | null | undefined): string {
  if (sec == null) return "—";
  if (sec < 0) return "0s";
  if (sec < 90) return `${sec}s`;
  const m = Math.round(sec / 60);
  if (m < 90) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

function firstNonEmpty(...vals: unknown[]): string | null {
  for (const v of vals) {
    if (v == null) continue;
    const s = String(v);
    if (s.length) return s;
  }
  return null;
}

function asArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function normalizeJobA(raw: OpsJobA): OpsJobA {
  return {
    ...raw,
    command: raw.command ?? null,
    trigger_mode: raw.trigger_mode ?? null,
    prompt: raw.prompt ?? null,
    branch: raw.branch ?? null,
    lease_ttl_minutes: raw.lease_ttl_minutes ?? null,
    timeout_minutes: raw.timeout_minutes ?? null,
    max_concurrency: raw.max_concurrency ?? null,
    work_probe_fn: raw.work_probe_fn ?? null,
    task_defaults: raw.task_defaults ?? null,
    project_id: raw.project_id ?? null,
    project_name: raw.project_name ?? null,
    project_kind: raw.project_kind ?? null,
    project_classification: raw.project_classification ?? null,
    alt_runtime_id: raw.alt_runtime_id ?? null,
    updated_at: raw.updated_at ?? null,
  };
}

/**
 * Fill command/trigger/probe/project from `ops_job_runtime_binds` when
 * `ops_jobs_list` omits them (prod until 20260813004500 merges). List wins
 * when it already has a value.
 */
export function mergePlaneAWithBinds(planeA: OpsJobA[], bindRaw: unknown): OpsJobA[] {
  const byName = new Map<string, Record<string, unknown>>();
  for (const row of asArray(bindRaw)) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const name = String(rec.name ?? "");
    if (name) byName.set(name, rec);
  }
  return planeA.map((j) => {
    const b = byName.get(j.name);
    if (!b) return normalizeJobA(j);
    return normalizeJobA({
      ...j,
      command: firstNonEmpty(j.command, b.command),
      trigger_mode: firstNonEmpty(j.trigger_mode, b.trigger_mode),
      work_probe_fn: firstNonEmpty(j.work_probe_fn, b.work_probe_fn),
      schedule_cron: firstNonEmpty(j.schedule_cron, b.schedule_cron),
      project_id: firstNonEmpty(j.project_id, b.project_id),
      primary_runtime_id: firstNonEmpty(j.primary_runtime_id, b.primary_runtime_id),
      runtime_name: firstNonEmpty(j.runtime_name, b.runtime_name),
      runtime_enabled:
        j.runtime_enabled ??
        (b.runtime_enabled == null ? null : Boolean(b.runtime_enabled)),
    });
  });
}

type ProjectNameRow = {
  id: string;
  name: string | null;
  kind: string | null;
  classification: string | null;
};

/** Resolve project names when the list RPC has ids but no join. */
export async function fillProjectNames(sb: Sb, jobs: OpsJobA[]): Promise<OpsJobA[]> {
  const missing = [
    ...new Set(
      jobs
        .filter((j) => j.project_id && !j.project_name)
        .map((j) => j.project_id as string),
    ),
  ];
  if (!missing.length) return jobs;
  const { data, error } = await sb
    .from("projects")
    .select("id,name,kind,classification")
    .in("id", missing);
  if (error || !data) return jobs;
  const byId = new Map<string, ProjectNameRow>();
  for (const row of data as ProjectNameRow[]) {
    if (row?.id) byId.set(row.id, row);
  }
  return jobs.map((j) => {
    if (!j.project_id || j.project_name) return j;
    const p = byId.get(j.project_id);
    if (!p) return j;
    return {
      ...j,
      project_name: p.name,
      project_kind: p.kind ?? j.project_kind,
      project_classification: p.classification ?? j.project_classification,
    };
  });
}

/** Admin-only read of both planes + master-tick status. */
export async function listOpsJobs(sb: Sb): Promise<OpsJobsData> {
  const [listRes, bindRes] = await Promise.all([
    sb.rpc("ops_routines_list", {}),
    sb.rpc("ops_routine_runtime_binds", {}),
  ]);
  if (listRes.error) throw new Error(errMsg(listRes.error, "ops_jobs_list failed"));
  const d = (listRes.data ?? {}) as Partial<OpsJobsData>;
  const listed = Array.isArray(d.plane_a) ? d.plane_a.map(normalizeJobA) : [];
  const merged = bindRes.error ? listed : mergePlaneAWithBinds(listed, bindRes.data);
  return {
    plane_a: await fillProjectNames(sb, merged),
    plane_b: Array.isArray(d.plane_b) ? d.plane_b : [],
    master_tick: (d.master_tick ?? {
      cron_active: false,
      status: "off",
      last_tick_at: null,
      last_skipped_reason: null,
      jobs_dispatched: 0,
      jobs_skipped_unbound: 0,
      jobs_considered: 0,
      last_job_dispatch_at: null,
    }) as MasterTick,
  };
}

/** Flip a plane-A job's `enabled`. Admin-only; writes one audit row. */
export async function setJobEnabled(
  sb: Sb,
  name: string,
  enabled: boolean,
): Promise<{ name: string; enabled: boolean; updated_at: string }> {
  const { data, error } = await sb.rpc("ops_routine_set_enabled", {
    p_name: name,
    p_enabled: enabled,
  });
  if (error) throw new Error(errMsg(error, "ops_job_set_enabled failed"));
  return data as { name: string; enabled: boolean; updated_at: string };
}

/** Flip a plane-B cron job's `active`. Admin-only; allowlist-gated; one audit row. */
export async function setCronActive(
  sb: Sb,
  jobname: string,
  active: boolean,
): Promise<{ jobname: string; jobid: number; active: boolean }> {
  const { data, error } = await sb.rpc("ops_cron_set_active", {
    p_jobname: jobname,
    p_active: active,
  });
  if (error) throw new Error(errMsg(error, "ops_cron_set_active failed"));
  return data as { jobname: string; jobid: number; active: boolean };
}

export type MeetingSyncCheck = { would_save: number; already_saved: number };

/**
 * Dry run of notion-sync with the admin's session: counts the notes a sync would
 * save and saves none. The database refuses to turn notion-sync-poll on without one.
 */
export async function checkMeetingSync(sb: Sb): Promise<MeetingSyncCheck> {
  const {
    data: { session },
  } = await sb.auth.getSession();
  if (!session?.access_token) throw new Error("no session");
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
  const res = await fetch(`${base}/functions/v1/notion-sync`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session.access_token}`,
      apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "",
    },
    body: JSON.stringify({ dry_run: true }),
  });
  const body = (await res.json().catch(() => null)) as {
    ok?: boolean;
    error?: string;
    message?: string;
    report?: { missing_ready: number; already_present: number };
  } | null;
  if (!body?.ok || !body.report) {
    if (body?.error === "unauthorized") throw new Error("admin only");
    throw new Error(body?.message || `The meeting sync check failed (${res.status}).`);
  }
  return { would_save: body.report.missing_ready, already_saved: body.report.already_present };
}

/**
 * A new/edited plane-A job definition (the operator, 2026-08-10: *"a simple way for me
 * to create job definitions for agent runtimes"*). Mirrors `ops_job_upsert`'s
 * parameters — see migration 20260810170100.
 */
export type OpsJobUpsertInput = {
  name: string;
  command: string;
  schedule_cron?: string | null;
  primary_runtime_id?: string | null;
  alt_runtime_id?: string | null;
  project_id?: string | null;
  trigger_mode?: string;
  work_probe_fn?: string | null;
  prompt?: string | null;
  branch?: string | null;
  /** NULL/undefined = leave as-is on update, and OFF on create. Never `false`
   * as a stand-in for "not supplied" — that switches a live job off on edit. */
  enabled?: boolean | null;
  lease_ttl_minutes?: number;
  timeout_minutes?: number;
  max_concurrency?: number;
  task_defaults?: Record<string, unknown> | null;
};

export type OpsJobUpsertResult = {
  name: string;
  created: boolean;
  enabled: boolean;
  command: string;
  schedule_cron: string | null;
  trigger_mode: string;
  primary_runtime_id: string | null;
  project_id: string | null;
  updated_at: string;
};

/** `trigger_mode` vocabulary — `job_definitions_trigger_mode_check`. */
export const OPS_TRIGGER_MODES = ["scheduled", "instant"] as const;

/**
 * Create or edit one job definition. Admin-only; writes one audit row. A new
 * job is created DISABLED — the operator turns it on with the existing toggle
 * once the binding renders, rather than having it fire on the next tick.
 */
export async function upsertOpsJob(
  sb: Sb,
  input: OpsJobUpsertInput,
): Promise<OpsJobUpsertResult> {
  const { data, error } = await sb.rpc("ops_routine_upsert", {
    p_name: input.name,
    p_command: input.command,
    p_schedule_cron: input.schedule_cron ?? null,
    p_primary_runtime_id: input.primary_runtime_id ?? null,
    p_alt_runtime_id: input.alt_runtime_id ?? null,
    p_project_id: input.project_id ?? null,
    p_trigger_mode: input.trigger_mode ?? "scheduled",
    p_work_probe_fn: input.work_probe_fn ?? null,
    p_prompt: input.prompt ?? null,
    p_branch: input.branch ?? "main",
    p_enabled: input.enabled ?? null,
    p_lease_ttl_minutes: input.lease_ttl_minutes ?? 30,
    p_timeout_minutes: input.timeout_minutes ?? 60,
    p_max_concurrency: input.max_concurrency ?? 1,
    p_task_defaults: input.task_defaults ?? null,
  });
  if (error) throw new Error(errMsg(error, "ops_job_upsert failed"));
  return data as OpsJobUpsertResult;
}

export type OpsJobDeleteResult = {
  name: string;
  deleted: boolean;
  was_enabled: boolean;
  job_runs_deleted: number;
  tasks_unlinked: number;
};

/** Drop one plane-A routine. Admin-only; writes one audit row. */
export async function deleteOpsJob(
  sb: Sb,
  name: string,
): Promise<OpsJobDeleteResult> {
  const { data, error } = await sb.rpc("ops_routine_delete", {
    p_name: name,
  });
  if (error) throw new Error(errMsg(error, "ops_routine_delete failed"));
  return data as OpsJobDeleteResult;
}

/** Browser ping so the Routines list reloads after a drawer delete. */
export const OPS_JOBS_CHANGED_EVENT = "cb:ops-jobs-changed";

export function notifyOpsJobsChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(OPS_JOBS_CHANGED_EVENT));
}
