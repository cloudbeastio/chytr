import { redirect } from "next/navigation";
import { MarketingAssetsBoard } from "@/components/MarketingAssetsBoard";
import { createClient } from "@/lib/supabase/server";

export default async function MarketingAssetsPage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  return <MarketingAssetsBoard />;
}
