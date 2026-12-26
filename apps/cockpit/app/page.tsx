import { redirect } from "next/navigation";
import { resolveAppHomePathForUser } from "@/lib/resolveAppHomePath";
import { createClient } from "@/lib/supabase/server";

/**
 * Authed root. `COCKPIT_HOME` overrides; otherwise task-first + New UI → `/home`,
 * else Approvals (the operator, 2026-11-29 — T#######).
 */
export default async function Home() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");
  const home = await resolveAppHomePathForUser(sb, user);
  redirect(home);
}