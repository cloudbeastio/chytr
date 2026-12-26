import { redirect } from "next/navigation";
import { AgentDetail } from "@/components/AgentDetail";
import { createClient } from "@/lib/supabase/server";

/** One agent runtime: recent tasks + sessions, plus an instant-task form. */
export default async function AgentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  const { id } = await params;
  return <AgentDetail runtimeId={id} />;
}
