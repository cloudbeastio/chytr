import { HomeTaskLink } from "@/components/home/HomeTaskLink";
import { taskPinHref } from "@/lib/navPrefs";
import type { HomeBriefSection } from "@/lib/homeBriefTypes";
import { homeSinceRows } from "@/lib/homeView";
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
  const rows = homeSinceRows(section.items);
  return (
    <HomeBriefSectionShell
      title={title}
      href="/tasks"
      linkLabel="Work"
      section={section}
      unavailableLabel="Recent changes"
      testId="home-brief-since-visit"
    >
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
    </HomeBriefSectionShell>
  );
}
