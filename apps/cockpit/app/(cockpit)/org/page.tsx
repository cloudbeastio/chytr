import { OrgDirectory } from "@/components/OrgDirectory";
import { isWorkspaceAdmin } from "@/lib/auth/workspaceAdmin";
import { NEW_UI_USER_PREF_KEY, resolveNewUi } from "@/lib/capabilityRegistry";
import { readFourDestinationsFlag } from "@/lib/fourDestinationsFlag";
import { createClient } from "@/lib/supabase/server";

export default async function OrgPage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();

  // The cockpit layout already gates auth; here the user only decides the
  // adminOnly directory hint. Fail closed: no user / failed lookup = member.
  const isAdmin = user ? await isWorkspaceAdmin(sb, user.id) : false;
  // Goose look (T#######) rides the same flag as the four-destination nav;
  // flag off renders today's directory unchanged.
  // Per-user "New UI" toggle (T#######) wins over the global flag.
  const goose = resolveNewUi(
    (user?.user_metadata as Record<string, unknown> | undefined)?.[
      NEW_UI_USER_PREF_KEY
    ],
    await readFourDestinationsFlag(sb),
  );

  return <OrgDirectory isAdmin={isAdmin} goose={goose} />;
}
