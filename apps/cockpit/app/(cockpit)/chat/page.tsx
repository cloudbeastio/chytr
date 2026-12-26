import { redirect } from "next/navigation";
import DeckChat from "@/components/DeckChat";
import { NEW_UI_USER_PREF_KEY, resolveNewUi } from "@/lib/capabilityRegistry";
import { readFourDestinationsFlag } from "@/lib/fourDestinationsFlag";
import { createClient } from "@/lib/supabase/server";

/**
 * The end-of-deck knowledge-graph chat + command launcher (design doc §6.1–6.2,
 * §7-P4) — "keep scrolling to talk to the knowledge graph." Rendered under the
 * `(cockpit)` route group for AppShell (nav, account menu), same as `/approvals`.
 * The swipe deck's own empty-state links here once the queue is drained — see
 * the report's Integration TODOs; that wiring is the orchestrator's, not this
 * drone's (SwipeDeck.tsx is another drone's file this wave).
 *
 * With New UI on, /chat redirects to the Goose sheet on Home (T#######,
 * design §7.9); with it off this page is unchanged.
 */
export default async function ChatPage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  const fourDestinations = resolveNewUi(
    (user.user_metadata as Record<string, unknown> | undefined)?.[NEW_UI_USER_PREF_KEY],
    await readFourDestinationsFlag(sb),
  );
  if (fourDestinations) redirect("/home?goose=open");

  return (
    <>
      <h1 style={{ marginBottom: "0.75rem" }}>Chat</h1>
      <DeckChat />
    </>
  );
}
