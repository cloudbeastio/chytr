import type { ReactNode } from "react";
import type { HomeBriefPayload } from "@/lib/homeBriefTypes";
import type { EscalationPostmortemData, HomeGoalsResult, HomeTaskLabel } from "@/lib/homeData";
import { GoalCards } from "./GooseHome";
import { HomeBriefDecisionsSection } from "./HomeBriefDecisionsSection";
import { HomeBriefEscalationsSection } from "./HomeBriefEscalationsSection";
import { HomeBriefGoalsAtRiskSection } from "./HomeBriefGoalsAtRiskSection";
import { HomeBriefGooseVerifiedSection } from "./HomeBriefGooseVerifiedSection";
import { HomeBriefMeetingsSection } from "./HomeBriefMeetingsSection";
import { HomeBriefMyOpenTasksSection } from "./HomeBriefMyOpenTasksSection";
import { HomeBriefSinceVisitSection } from "./HomeBriefSinceVisitSection";
import { HomeVisitMarker } from "./HomeVisitMarker";
import styles from "./GooseHome.module.css";

export function HomeBrief({
  eyebrow,
  greeting,
  subline,
  brief,
  nowIso,
  timeZone,
  quickAccess,
  goal,
  postmortem,
  escalationTaskLabels,
  sinceVisitTitle,
  isAdmin = false,
}: {
  eyebrow: string;
  greeting: string;
  subline: string;
  brief: HomeBriefPayload;
  nowIso: string;
  timeZone: string;
  quickAccess?: ReactNode;
  goal: HomeGoalsResult;
  postmortem: EscalationPostmortemData | null;
  escalationTaskLabels: Record<string, HomeTaskLabel>;
  sinceVisitTitle: string;
  isAdmin?: boolean;
}) {
  const { sections } = brief;

  return (
    <div className={styles.home} data-testid="home-brief">
      <header className={styles.hello}>
        <p className={styles.eyebrow}>{eyebrow}</p>
        <h1 className={styles.greeting}>{greeting}</h1>
        <p className={styles.subline}>{subline}</p>
      </header>

      <GoalCards data={goal} />

      {/* T#######: one Decisions section (top 5). `priorities` stays in the
          RPC payload for older pages but is not drawn. */}

      <HomeBriefDecisionsSection section={sections.decisions_ready} />
      {/* T#######: directly under Decisions, above Since your last visit. */}
      <HomeBriefMyOpenTasksSection section={sections.my_open_tasks} nowIso={nowIso} timeZone={timeZone} />
      <HomeBriefMeetingsSection section={sections.meetings} />
      <HomeBriefGoalsAtRiskSection section={sections.goals_at_risk} />
      <HomeBriefGooseVerifiedSection section={sections.goose_verified} />
      <HomeBriefSinceVisitSection
        section={sections.since_last_visit}
        nowIso={nowIso}
        title={sinceVisitTitle}
      />
      <HomeBriefEscalationsSection
        section={sections.escalations}
        postmortem={postmortem}
        taskLabels={escalationTaskLabels}
        isAdmin={isAdmin}
      />

      {quickAccess}
      <HomeVisitMarker />
    </div>
  );
}