/**
 * Runtime task-completion heatmap — typed seam over
 * public.runtime_task_heatmap / public.runtime_task_heatmap_drilldown.
 * T#######: which agent runtimes (Claude, Cursor, Grok bots) we use most,
 * for which parts of the business, by day/month/year. T#######: rows are
 * totals per runtime TYPE only (no per-runtime detail), so the drilldown
 * aggregates by type too — see
 * supabase/migrations/(earlier migration).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export type HeatmapBucket = "day" | "month" | "year";

export type HeatmapCell = {
  provider: string;
  /** The exact ops.agent_runtimes.runtime value, or sentinel 'human' for the
   * synthetic Human/unassigned row (T#######) — the finer grouping axis,
   * one value per option in `AGENT_RUNTIME_OPTIONS` (lib/cbmain.ts). */
  runtime: string;
  runtime_id: string | null;
  runtime_name: string;
  /** YYYY-MM-DD, the bucket's start day in America/Los_Angeles. */
  bucket_start: string;
  completed: number;
};

export type RuntimeHeatmapPayload = {
  generated_at?: string | null;
  bucket: HeatmapBucket;
  timezone?: string | null;
  role_id?: string | null;
  range_start?: string | null;
  rows: HeatmapCell[];
};

export function emptyRuntimeHeatmap(bucket: HeatmapBucket = "day"): RuntimeHeatmapPayload {
  return { generated_at: null, bucket, rows: [] };
}

export async function getRuntimeTaskHeatmap(
  sb: SupabaseClient,
  opts: { bucket: HeatmapBucket; roleId?: string | null },
): Promise<RuntimeHeatmapPayload> {
  const { data, error } = await sb.rpc("runtime_task_heatmap", {
    p_bucket: opts.bucket,
    p_role_id: opts.roleId ?? null,
    p_owner_user_id: null,
  });
  if (error) throw new Error(error.message || "runtime_task_heatmap failed");

  const raw = (data ?? {}) as Partial<RuntimeHeatmapPayload>;
  return {
    generated_at: raw.generated_at ?? null,
    bucket: (raw.bucket as HeatmapBucket) ?? opts.bucket,
    timezone: raw.timezone ?? null,
    role_id: raw.role_id ?? null,
    range_start: raw.range_start ?? null,
    rows: Array.isArray(raw.rows) ? (raw.rows as HeatmapCell[]) : [],
  };
}

export type HeatmapDrilldownTask = {
  id: string;
  short_id: string | null;
  title: string;
  project_id: string | null;
  project_name: string | null;
  completed_at: string;
};

export type HeatmapDrilldownPayload = {
  generated_at?: string | null;
  bucket: HeatmapBucket;
  bucket_start: string;
  /** The runtime TYPE this drilldown aggregates (an AgentRuntimeKind value,
   * 'human' for the Human/unassigned row, or 'other') — not a single
   * runtime's id (T#######: no per-runtime drilldown any more). */
  runtime_type: string | null;
  role_id?: string | null;
  rows: HeatmapDrilldownTask[];
};

export function emptyRuntimeHeatmapDrilldown(
  bucket: HeatmapBucket,
  bucketStart: string,
  runtimeType: string | null,
): HeatmapDrilldownPayload {
  return { generated_at: null, bucket, bucket_start: bucketStart, runtime_type: runtimeType, rows: [] };
}

export async function getRuntimeTaskHeatmapDrilldown(
  sb: SupabaseClient,
  opts: {
    bucket: HeatmapBucket;
    bucketStart: string;
    runtimeType: string | null;
    roleId?: string | null;
  },
): Promise<HeatmapDrilldownPayload> {
  const { data, error } = await sb.rpc("runtime_task_heatmap_drilldown", {
    p_bucket: opts.bucket,
    p_bucket_start: opts.bucketStart,
    p_runtime_type: opts.runtimeType,
    p_role_id: opts.roleId ?? null,
    p_owner_user_id: null,
  });
  if (error) {
    throw new Error(error.message || "runtime_task_heatmap_drilldown failed");
  }

  const raw = (data ?? {}) as Partial<HeatmapDrilldownPayload>;
  return {
    generated_at: raw.generated_at ?? null,
    bucket: (raw.bucket as HeatmapBucket) ?? opts.bucket,
    bucket_start: raw.bucket_start ?? opts.bucketStart,
    runtime_type: raw.runtime_type ?? opts.runtimeType,
    role_id: raw.role_id ?? null,
    rows: Array.isArray(raw.rows) ? (raw.rows as HeatmapDrilldownTask[]) : [],
  };
}
