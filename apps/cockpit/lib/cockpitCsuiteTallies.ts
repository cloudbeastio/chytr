/**
 * C-Suite completed-task tallies — typed seam over public.csuite_task_tallies
 * RPC. T#######: top-of-/dash panel, tasks completed per day/week/month,
 * tallied by C-suite role with a full desk-subtree rollup.
 * See supabase/migrations/(earlier migration).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export type CsuiteTallyPeriod = "day" | "week" | "month";

export type CsuiteTallyRole = {
  key: string;
  label: string;
  desk_project_id: string | null;
  desk_project_name: string | null;
  day: number;
  week: number;
  month: number;
};

export type CsuiteTalliesPayload = {
  generated_at?: string | null;
  roles: CsuiteTallyRole[];
};

export function emptyCsuiteTallies(): CsuiteTalliesPayload {
  return { generated_at: null, roles: [] };
}

export async function getCsuiteTallies(
  sb: SupabaseClient,
): Promise<CsuiteTalliesPayload> {
  const { data, error } = await sb.rpc("csuite_task_tallies", {
    p_owner_user_id: null,
  });
  if (error) throw new Error(error.message || "csuite_task_tallies failed");

  const raw = (data ?? {}) as Partial<CsuiteTalliesPayload>;
  return {
    generated_at: raw.generated_at ?? null,
    roles: Array.isArray(raw.roles) ? raw.roles : [],
  };
}
