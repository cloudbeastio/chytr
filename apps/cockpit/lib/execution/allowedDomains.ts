import type { SupabaseClient } from "@supabase/supabase-js";
import { isWorkspaceAdmin } from "@/lib/auth/workspaceAdmin";

export type HostAllowedDomainsResult =
  | { ok: true; value: string[] | null }
  | { ok: false; message: string };

/**
 * Domain wall for execution RPCs (§2.5). Workspace admin → null (no extra wall).
 * Member → goose_settings_user.allowed_domains; SQL NULL = no restriction.
 */
export async function resolveHostAllowedDomains(
  sb: SupabaseClient,
  userId: string,
): Promise<HostAllowedDomainsResult> {
  try {
    if (await isWorkspaceAdmin(sb, userId)) {
      return { ok: true, value: null };
    }
    const { data, error } = await sb
      .from("goose_settings_user")
      .select("allowed_domains")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) {
      return {
        ok: false,
        message: error.message || "goose_settings_user read failed",
      };
    }
    const raw = (data as { allowed_domains?: unknown } | null)?.allowed_domains;
    if (raw == null) return { ok: true, value: null };
    if (!Array.isArray(raw)) {
      return { ok: false, message: "invalid allowed_domains shape" };
    }
    const domains = raw.filter((d): d is string => typeof d === "string");
    return { ok: true, value: domains.length ? domains : null };
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : String(e),
    };
  }
}