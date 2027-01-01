import { HomeTaskLink } from "@/components/home/HomeTaskLink";
import { taskPinHref } from "@/lib/navPrefs";
import { openCountsLine, type HomeBriefSection } from "@/lib/homeBriefTypes";
import { HOME_LIST_LIMIT, homeOpenTaskRows } from "@/lib/homeView";
import { HomeBriefSectionShell } from "./HomeBriefSectionShell";
import styles from "./GooseHome.module.css";

// T#######: "Your open tasks" — the signed-in viewer's own tasks. One line of
// counts by stage (Backlog … Review, zeros shown, plain text), then the first
// 5 started tasks by due date (overdue first). Backlog is counted, not listed.
// Same look as Since your last visit; the whole row opens the task drawer.
export function HomeBriefMyOpenTasksSection({
  section,
  nowIso,
  timeZone,
}: {
  section: HomeBriefSection;
  nowIso: string;
  /** Zone the due dates are shown in (lib/cockpitTimeZone.ts). */
  timeZone: string;
}) {
  const counts = openCountsLine(section.open_counts);
  const now = new Date(nowIso);
  const rows = homeOpenTaskRows(
    section.items,
    Number.isFinite(now.getTime()) ? now : new Date(),
    HOME_LIST_LIMIT,
    timeZone,
  );
  return (
    <HomeBriefSectionShell
      title="Your open tasks"
      href="/tasks?view=mine"
      linkLabel="My tasks"
      section={section}
      unavailableLabel="Your open tasks"
      testId="home-brief-my-open-tasks"
      showWhenEmpty={counts !== null}
    >
      {counts ? (
        <div
          className={`${styles.goalStats} ${styles.statsWrap}`}
          data-testid="home-open-task-counts"
        >
          {counts.map((c) => (
            <span key={c.key}>
              {c.label}: {c.count}
            </span>
          ))}
        </div>
      ) : null}
      {rows.length > 0 ? (
        <ul className={styles.sinceList}>
          {rows.map((row) => (
            <li key={row.key}>
              <HomeTaskLink
                taskId={row.taskId}
                href={taskPinHref(row.taskId)}
                className={styles.sinceRow}
                title={`Open ${row.taskLine}`}
              >
                <span className={styles.rowText}>
                  <span className={styles.sinceTaskLine} data-testid="home-open-task-line">
                    {row.taskLine}
                  </span>
                  <span className={styles.rowMeta}>{row.meta}</span>
                </span>
              </HomeTaskLink>
            </li>
          ))}
        </ul>
      ) : null}
      {/* T#######: open the Tasks "Upcoming" view (tasks by due day, backlog included). */}
      <a
        href="/tasks?view=upcoming"
        className={styles.sectionLink}
        data-testid="home-see-upcoming"
      >
        See upcoming
      </a>
    </HomeBriefSectionShell>
  );
}
