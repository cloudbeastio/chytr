import { redirect } from "next/navigation";
import { WorkItemsBoard } from "@/components/WorkItemsBoard";
import { createClient } from "@/lib/supabase/server";

export default async function WorkItemsPage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  return <WorkItemsBoard />;
}
