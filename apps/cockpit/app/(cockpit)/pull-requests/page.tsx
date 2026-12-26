import { redirect } from "next/navigation";
import { PullRequestsBoard } from "@/components/PullRequestsBoard";
import { createClient } from "@/lib/supabase/server";

export default async function PullRequestsPage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  return <PullRequestsBoard />;
}
