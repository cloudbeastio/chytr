import { redirect } from "next/navigation";
import { TasksBoard } from "@/components/TasksBoard";
import { createClient } from "@/lib/supabase/server";
import { OWNER_USER_ID } from "@/lib/types";

export default async function TasksPage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  return <TasksBoard userId={user.id || OWNER_USER_ID} />;
}
