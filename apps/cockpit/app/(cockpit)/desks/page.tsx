import { redirect } from "next/navigation";
import { Suspense } from "react";
import { DesksWorkspace } from "@/components/DesksWorkspace";
import { createClient } from "@/lib/supabase/server";
import { OWNER_USER_ID } from "@/lib/types";

export default async function DesksPage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  return (
    <Suspense fallback={null}>
      <DesksWorkspace userId={user.id || OWNER_USER_ID} />
    </Suspense>
  );
}
