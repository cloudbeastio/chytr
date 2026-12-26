import { redirect } from "next/navigation";
import { ActivitiesBoard } from "@/components/ActivitiesBoard";
import { createClient } from "@/lib/supabase/server";

export default async function ActivitiesPage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  return <ActivitiesBoard />;
}
