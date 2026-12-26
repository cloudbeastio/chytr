import { redirect } from "next/navigation";
import { isWorkspaceAdmin } from "@/lib/auth/workspaceAdmin";
import { createClient } from "@/lib/supabase/server";

/**
 * Every /settings/* surface is admin-only (T#######). The nav is hidden for
 * members (T#######) but a direct URL still rendered the page; this guard
 * closes that. Fail closed: signed-out → /login, anyone not owner|admin → /.
 * The API routes and SQL RPCs behind these pages enforce the same rule.
 */
export default async function SettingsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");
  if (!(await isWorkspaceAdmin(sb, user.id))) redirect("/");
  return <>{children}</>;
}
