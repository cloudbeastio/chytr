import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

export async function getRoutineConfig(
  sb: SupabaseClient,
  slug: string,
): Promise<{ enabled: boolean; max_work_units: number; model_override: string | null } | null> {
  const { data, error } = await sb.from("routine_config").select("enabled, max_work_units, model_override").eq(
    "slug",
    slug,
  ).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    enabled: Boolean((data as { enabled: boolean }).enabled),
    max_work_units: Number((data as { max_work_units: number }).max_work_units ?? 50),
    model_override: (data as { model_override: string | null }).model_override,
  };
}

export async function startRoutineRun(
  sb: SupabaseClient,
  slug: string,
  meta: Record<string, unknown> = {},
  parentRunId?: number | null,
): Promise<number> {
  const row: Record<string, unknown> = {
    routine_slug: slug,
    status: "running",
    metadata: meta,
  };
  if (parentRunId != null) row.parent_run_id = parentRunId;

  const { data, error } = await sb.from("routine_runs").insert(row).select("id").single();
  if (error) throw error;
  return Number((data as { id: number }).id);
}

export async function finishRoutineRun(
  sb: SupabaseClient,
  id: number,
  patch: Partial<{
    status: string;
    work_units: number | null;
    summary: string | null;
    error: string | null;
    model: string | null;
    input_tokens: number | null;
    output_tokens: number | null;
    cost_usd: number | null;
    metadata: Record<string, unknown>;
    metadataMerge?: Record<string, unknown>;
  }>,
): Promise<void> {
  let metadata: Record<string, unknown> | undefined;
  if (patch.metadataMerge) {
    const { data } = await sb.from("routine_runs").select("metadata").eq("id", id).maybeSingle();
    const cur = (data as { metadata?: Record<string, unknown> } | null)?.metadata ?? {};
    metadata = { ...cur, ...patch.metadataMerge };
  } else if (patch.metadata !== undefined) {
    metadata = patch.metadata;
  }

  const { metadataMerge: _omit, metadata: _omit2, ...rest } = patch;
  const { error } = await sb.from("routine_runs").update({
    ...rest,
    ...(metadata !== undefined ? { metadata } : {}),
    finished_at: new Date().toISOString(),
  }).eq("id", id);
  if (error) throw error;
}
