import { GooseSettings } from "@/components/settings/GooseSettings";
import { isWorkspaceAdmin } from "@/lib/auth/workspaceAdmin";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Goose settings" };

/**
 * Settings → Goose (T#######, design §5.3 / task item 24). The personal
 * section is for every user; the organization section is admin-only. The
 * same check the cockpit layout and the API routes use decides it, and it
 * fails closed: no user or a failed lookup is a member. The org routes
 * refuse non-admins on the server whatever this page shows.
 */
export default async function GooseSettingsPage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  const isAdmin = user ? await isWorkspaceAdmin(sb, user.id) : false;
  return <GooseSettings isAdmin={isAdmin} />;
}
