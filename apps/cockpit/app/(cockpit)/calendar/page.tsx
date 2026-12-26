import { redirect } from "next/navigation";
import { CalendarPanel } from "@/components/ops/CalendarPanel";
import { createClient } from "@/lib/supabase/server";
import { OWNER_USER_ID } from "@/lib/types";

export default async function CalendarPage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  return <CalendarPanel userId={user.id || OWNER_USER_ID} />;
}
