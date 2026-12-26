import { redirect } from "next/navigation";
import { CasesBoard } from "@/components/CasesBoard";
import { createClient } from "@/lib/supabase/server";

export default async function CasesPage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  return <CasesBoard />;
}
