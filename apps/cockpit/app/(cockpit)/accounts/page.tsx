import { redirect } from "next/navigation";
import { EntityMirror } from "@/components/EntityMirror";
import { createClient } from "@/lib/supabase/server";
import { OWNER_USER_ID } from "@/lib/types";

export default async function AccountsPage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  return <EntityMirror kind="accounts" userId={user.id || OWNER_USER_ID} />;
}
