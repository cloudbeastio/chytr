import type { SupabaseClient } from "@supabase/supabase-js";
import { FOUR_DESTINATIONS_FLAG } from "@/lib/capabilityRegistry";

/**
 * Four-destinations flag (T####### slice 1; shared with /org for the Goose
 * look, T#######). ON only when the row reads as the value true; any error,
 * missing row, or RLS denial ⇒ OFF (legacy nav + pages, byte-identical).
 * app_settings is owner/admin-readable under current RLS, so members see the
 * legacy nav in v1 by design (slice doc §2.3); absent ⇒ off.
 */
export async function readFourDestinationsFlag(
  sb: SupabaseClient,
): Promise<boolean> {
  try {
    const { data, error } = await sb
      .from("app_settings")
      .select("value")
      .eq("key", FOUR_DESTINATIONS_FLAG)
      .maybeSingle();
    // value is jsonb elsewhere (stored strings/objects) — accept the jsonb
    // boolean true or the string "true", nothing else.
    const value = (data as { value?: unknown } | null)?.value;
    return !error && (value === true || value === "true");
  } catch {
    return false;
  }
}
