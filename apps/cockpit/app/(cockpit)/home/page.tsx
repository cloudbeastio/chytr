import { redirect } from "next/navigation";
import { HomeBrief } from "@/components/home/HomeBrief";
import { GooseHome } from "@/components/home/GooseHome";
import {
  loadEscalationPostmortem,
  loadHomeBrief,
  loadHomeTaskLabels,
  loadHomeGoals,
  loadNeedsYou,
  loadSinceYouLeft,
  readFourDestinationsFlag,
} from "@/lib/homeData";
import { HOME_VISIT_USER_PREF_KEY } from "@/lib/homeVisit";
import { isWorkspaceAdmin } from "@/lib/auth/workspaceAdmin";
import {
  dateEyebrow,
  decisionsLine,
  firstNameFor,
  greetingLine,
  hourInTz,
} from "@/lib/homeView";
import { GooseHomeQuickAccess } from "@/components/home/GooseHomeQuickAccess";
import { NEW_UI_USER_PREF_KEY, resolveNewUi } from "@/lib/capabilityRegistry";
import { PINS_USER_PREF_KEY } from "@/lib/navPrefs";
import { HOME_GOALS_USER_PREF_KEY } from "@/lib/homeGoals";
import {
  readTaskFirstFlag,
  resolveTaskFirst,
  TASK_FIRST_USER_PREF_KEY,
} from "@/lib/taskFirstFlag";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Home" };
export const dynamic = "force-dynamic";

/**
 * T####### — Goose look, part 2: the Home destination (greeting, goal card,
 * Needs you, Since you left). Lives behind feature.cockpit_four_destinations:
 * with the flag off this route sends you to /dash, so Home behaves exactly as
 * before. Read-only — every section is a SELECT / read RPC on the session.
 */
export default async function HomePage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  // Per-user "New UI" toggle (T#######) wins over the global flag.
  const newUi = resolveNewUi(
    (user.user_metadata as Record<string, unknown> | undefined)?.[
      NEW_UI_USER_PREF_KEY
    ],
    await readFourDestinationsFlag(sb),
  );
  if (!newUi) redirect("/dash");

  const now = new Date();
  const name = firstNameFor(user.email, user.user_metadata as Record<string, unknown> | null);
  const meta = user.user_metadata as Record<string, unknown> | undefined;
  const quickAccess = (
    <GooseHomeQuickAccess enabled={newUi} userId={user.id} pins={meta?.[PINS_USER_PREF_KEY]} />
  );

  const taskFirst = resolveTaskFirst(
    meta?.[TASK_FIRST_USER_PREF_KEY],
    await readTaskFirstFlag(sb),
  );

  if (taskFirst) {
    const homeVisitRaw = meta?.[HOME_VISIT_USER_PREF_KEY];
    const [briefLoad, goal, postmortem, isAdmin] = await Promise.all([
      loadHomeBrief(sb, user.id, homeVisitRaw, now),
      loadHomeGoals(sb, meta?.[HOME_GOALS_USER_PREF_KEY]),
      loadEscalationPostmortem(sb, user.id, now),
      // Fails closed (not admin) — only picks the Escalations link target.
      isWorkspaceAdmin(sb, user.id).catch(() => false),
    ]);
    if (briefLoad.ok) {
      const sinceVisitTitle =
        briefLoad.since === null ? "Last 24 hours" : "Since your last visit";
      const readyCount = briefLoad.brief.sections.decisions_ready.items.length;
      const labelIds = [
        ...briefLoad.brief.sections.escalations.source_ids,
        ...(postmortem?.recurring ?? []).map((r) => r.parent_task_id),
      ];
      const escalationTaskLabels = await loadHomeTaskLabels(sb, labelIds);
      return (
        <HomeBrief
          eyebrow={dateEyebrow(now)}
          greeting={greetingLine(name, hourInTz(now))}
          subline={decisionsLine(readyCount)}
          brief={briefLoad.brief}
          nowIso={now.toISOString()}
          quickAccess={quickAccess}
          goal={goal}
          postmortem={postmortem}
          escalationTaskLabels={escalationTaskLabels}
          sinceVisitTitle={sinceVisitTitle}
          isAdmin={isAdmin}
        />
      );
    }
  }

  const [goal, needs, since] = await Promise.all([
    loadHomeGoals(sb, meta?.[HOME_GOALS_USER_PREF_KEY]),
    loadNeedsYou(sb, 5),
    loadSinceYouLeft(sb, user.id, now, 5),
  ]);

  return (
    <GooseHome
      eyebrow={dateEyebrow(now)}
      greeting={greetingLine(name, hourInTz(now))}
      subline={needs.error ? "Couldn't load your decisions." : decisionsLine(needs.ready_count)}
      goal={goal}
      needs={needs}
      since={since}
      nowIso={now.toISOString()}
      quickAccess={quickAccess}
    />
  );
}
