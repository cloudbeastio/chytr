import { redirect } from "next/navigation";
import { DealsBoard } from "@/components/DealsBoard";
import { createClient } from "@/lib/supabase/server";
import { OWNER_USER_ID } from "@/lib/types";

export default async function SalesPage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  return <DealsBoard userId={user.id || OWNER_USER_ID} />;
}
