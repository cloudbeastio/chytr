import { redirect } from "next/navigation";
import { NavHistoryView } from "@/components/history/NavHistoryView";
import { NEW_UI_USER_PREF_KEY, resolveNewUi } from "@/lib/capabilityRegistry";
import { readFourDestinationsFlag } from "@/lib/homeData";
import { PINS_USER_PREF_KEY } from "@/lib/navPrefs";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "History" };
export const dynamic = "force-dynamic";

/** T####### — full chronological nav log (localStorage), New UI only. */
export default async function HistoryPage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  const meta = user.user_metadata as Record<string, unknown> | undefined;
  const newUi = resolveNewUi(meta?.[NEW_UI_USER_PREF_KEY], await readFourDestinationsFlag(sb));
  if (!newUi) redirect("/dash");

  return (
    <NavHistoryView
      enabled={newUi}
      userId={user.id}
      pins={meta?.[PINS_USER_PREF_KEY]}
    />
  );
}