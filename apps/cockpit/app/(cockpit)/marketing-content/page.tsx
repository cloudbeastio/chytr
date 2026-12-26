import { redirect } from "next/navigation";
import { MarketingContentBoard } from "@/components/MarketingContentBoard";
import { createClient } from "@/lib/supabase/server";

export default async function MarketingContentPage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  return <MarketingContentBoard />;
}
