import { redirect } from "next/navigation";
import { isWorkspaceAdmin } from "@/lib/auth/workspaceAdmin";
import { createClient } from "@/lib/supabase/server";

/** /escalations is admin-only (T#######). */
export default async function EscalationsLayout({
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