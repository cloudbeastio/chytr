import type { SupabaseClient } from "@supabase/supabase-js";

/** Access token from cookie session — for Edge function calls that need Bearer. */
export async function sessionAccessToken(
  sb: SupabaseClient,
): Promise<string | null> {
  const { data, error } = await sb.auth.getSession();
  if (error || !data.session?.access_token) return null;
  return data.session.access_token;
}
