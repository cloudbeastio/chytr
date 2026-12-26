import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * True when the user holds an active owner|admin workspace membership.
 * Fails closed: a failed lookup is "not an admin", never "admin" (T#######).
 * Shared by the cockpit layout (nav), the /settings layout (routes) and the
 * admin-only API routes so the three can never disagree.
 */
export async function isWorkspaceAdmin(
  sb: SupabaseClient,
  userId: string,
): Promise<boolean> {
  const { data, error } = await sb
    .from("workspace_members")
    .select("role")
    .eq("user_id", userId)
    .is("deactivated_at", null);
  if (error) return false;
  return ((data ?? []) as Array<{ role: string }>).some(
    (m) => m.role === "owner" || m.role === "admin",
  );
}
