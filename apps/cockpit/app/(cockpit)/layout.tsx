import { redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { DomainsProvider } from "@/components/DomainsProvider";
import { EntityDrawerOutlet, EntityDrawerProvider } from "@/components/EntityDrawer";
import { GooseProvider } from "@/components/goose/GooseProvider";
import { isWorkspaceAdmin } from "@/lib/auth/workspaceAdmin";
import { NEW_UI_USER_PREF_KEY, resolveNewUi } from "@/lib/capabilityRegistry";
import { TaskFirstProvider } from "@/components/TaskFirstProvider";
import { readFourDestinationsFlag } from "@/lib/fourDestinationsFlag";
import {
  readTaskFirstFlag,
  resolveTaskFirst,
  TASK_FIRST_USER_PREF_KEY,
} from "@/lib/taskFirstFlag";
import { PINS_USER_PREF_KEY, THEME_USER_PREF_KEY } from "@/lib/navPrefs";
import { readOrgProfile } from "@/lib/orgProfile";
import { createClient } from "@/lib/supabase/server";

export default async function CockpitLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();

  if (!user) redirect("/login");

  // Admin nav is for workspace owner|admin only (T#######). Fail closed: a
  // failed lookup hides the section rather than exposing it to a member.
  const isAdmin = await isWorkspaceAdmin(sb, user.id);

  // Four-destinations flag (T####### slice 1): FOUR_DESTINATIONS_FLAG via the
  // shared reader — any error, missing row, or RLS denial ⇒ OFF (legacy nav).
  // Per-user "New UI" toggle (account menu, T#######): the user's own choice
  // wins; with no choice yet, the global flag is the default.
  const meta = (user.user_metadata as Record<string, unknown> | undefined) ?? {};
  const fourDestinations = resolveNewUi(
    (user.user_metadata as Record<string, unknown> | undefined)?.[
      NEW_UI_USER_PREF_KEY
    ],
    await readFourDestinationsFlag(sb),
  );

  const taskFirst = resolveTaskFirst(
    meta[TASK_FIRST_USER_PREF_KEY],
    await readTaskFirstFlag(sb),
  );

  // Organization logo for the New UI brand (Settings → Organization).
  const org = fourDestinations ? await readOrgProfile(sb) : null;

  return (
    <DomainsProvider>
      {/* Goose chat anywhere (T#######, design §7.1): the provider sits inside
          the drawer provider and outside the shell. The drawer itself renders
          through the outlet so its Goose bar is inside the Goose context too.
          With New UI off the provider is inert and renders nothing of its own. */}
      <TaskFirstProvider enabled={taskFirst}>
      <EntityDrawerProvider userId={user.id} outlet="external">
        <GooseProvider userId={user.id} enabled={fourDestinations}>
          <AppShell
            email={user.email ?? null}
            userId={user.id}
            theme={meta[THEME_USER_PREF_KEY]}
            pins={meta[PINS_USER_PREF_KEY]}
            orgName={org?.name ?? null}
            orgLogo={Boolean(org?.logo_asset_id)}
            isAdmin={isAdmin}
            fourDestinations={fourDestinations}
          >
            {children}
          </AppShell>
          <EntityDrawerOutlet />
        </GooseProvider>
      </EntityDrawerProvider>
      </TaskFirstProvider>
    </DomainsProvider>
  );
}
