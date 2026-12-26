import { redirect } from "next/navigation";
import { IcpFitIntentGrid } from "@/components/IcpFitIntentGrid";
import { IcpProfilesBoard } from "@/components/IcpProfilesBoard";
import { IcpWinRateCard } from "@/components/IcpWinRateCard";
import { createClient } from "@/lib/supabase/server";

export default async function MarketingIcpPage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  return (
    <>
      <IcpProfilesBoard />
      <IcpFitIntentGrid />
      <IcpWinRateCard />
    </>
  );
}
