import { HomeTaskLink } from "@/components/home/HomeTaskLink";
import { taskPinHref } from "@/lib/navPrefs";
import { statusCountsLine, type HomeBriefSection } from "@/lib/homeBriefTypes";
import { homeListPreview, homeSinceRows } from "@/lib/homeView";
import { HomeBriefSectionShell } from "./HomeBriefSectionShell";
import styles from "./GooseHome.module.css";

// T#######: line one = task number + title, line two = status update + PT
// date/time; the whole row opens the task drawer. One row per task.
export function HomeBriefSinceVisitSection({
  section,
  title = "Since your last visit",
}: {
  section: HomeBriefSection;
  nowIso: string;
  title?: string;
}) {
  // T#######: cap after grouping by task, so 5 rows = 5 tasks.
  const rows = homeListPreview(homeSinceRows(section.items)).rows;
  // T#######: counts by current status, every matching task (not just the
  // rows). Plain text: the board cannot filter by "since my last visit".
  const counts = statusCountsLine(section.status_counts);
  return (
    <HomeBriefSectionShell
      title={title}
      href="/tasks"
      linkLabel="Work"
      section={section}
      unavailableLabel="Recent changes"
      testId="home-brief-since-visit"
      showWhenEmpty={counts !== null}
    >
      {counts ? (
        <div
          className={`${styles.goalStats} ${styles.statsWrap}`}
          data-testid="home-since-status-counts"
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
          {rows.map((row) => {
            if (row.taskId && row.taskLine) {
              const meta = [row.status, row.when].filter(Boolean).join(" · ");
              return (
                <li key={row.key}>
                  <HomeTaskLink
                    taskId={row.taskId}
                    href={taskPinHref(row.taskId)}
                    className={styles.sinceRow}
                    title={`Open ${row.taskLine}`}
                  >
                    <span className={styles.rowText}>
                      <span className={styles.sinceTaskLine} data-testid="home-since-task-line">
                        {row.taskLine}
                      </span>
                      <span className={styles.rowMeta}>{meta}</span>
                    </span>
                  </HomeTaskLink>
                </li>
              );
            }
            // No task the viewer can open: status and time, no link.
            return (
              <li key={row.key}>
                <div className={styles.sinceRow}>
                  <span className={styles.rowText}>
                    <span className={styles.sinceTitle}>{row.status}</span>
                    {row.when ? <span className={styles.rowMeta}>{row.when}</span> : null}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </HomeBriefSectionShell>
  );
}
