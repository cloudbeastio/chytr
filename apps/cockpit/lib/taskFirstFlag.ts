import type { SupabaseClient } from "@supabase/supabase-js";

export const TASK_FIRST_FLAG = "feature.cockpit_task_first";

/** Per-user override in auth user_metadata (§4.2). */
export const TASK_FIRST_USER_PREF_KEY = "cockpit_task_first";

/**
 * Task-first Cockpit (T#######). ON only when the row reads as true; any error,
 * missing row, or RLS denial reads as OFF (§4.2).
 */
export async function readTaskFirstFlag(sb: SupabaseClient): Promise<boolean> {
  try {
    const { data, error } = await sb
      .from("app_settings")
      .select("value")
      .eq("key", TASK_FIRST_FLAG)
      .maybeSingle();
    const value = (data as { value?: unknown } | null)?.value;
    return !error && (value === true || value === "true");
  } catch {
    return false;
  }
}

/** User preference wins when set; else the global app_settings flag (§4.2). */
export function resolveTaskFirst(
  userPref: unknown,
  globalFlag: boolean,
): boolean {
  if (userPref === true || userPref === "true") return true;
  if (userPref === false || userPref === "false") return false;
  return globalFlag;
}