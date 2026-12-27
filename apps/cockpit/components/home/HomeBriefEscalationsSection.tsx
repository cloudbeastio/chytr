import Link from "next/link";
import { HomeTaskLink } from "@/components/home/HomeTaskLink";
import type { HomeBriefSection } from "@/lib/homeBriefTypes";
import { escalationsLink, homeEscalationRows, homeListPreview } from "@/lib/homeView";
import { taskPinHref } from "@/lib/navPrefs";
import type {
  EscalationPostmortemData,
  HomeTaskLabel,
} from "@/lib/homeData";
import { HomeBriefSectionShell } from "./HomeBriefSectionShell";
import styles from "./GooseHome.module.css";

type PostmortemCountKey =
  | "received"
  | "resolved"
  | "reopened"
  | "still_blocked"
  | "resumed";

const COUNT_LABELS: [PostmortemCountKey, string][] = [
  ["received", "Received"],
  ["resolved", "Resolved"],
  ["reopened", "Reopened"],
  ["still_blocked", "Still blocked"],
  ["resumed", "Resumed"],
];

function countsOf(section: HomeBriefSection): Record<string, number> {
  const first = section.items[0];
  const counts = first?.counts;
  if (typeof counts !== "object" || counts === null || Array.isArray(counts)) {
    return {};
  }
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(counts as Record<string, unknown>)) {
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0m";
  const totalMin = Math.round(ms / 60_000);
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function taskRowLabel(
  taskId: string,
  labels: Record<string, HomeTaskLabel>,
): { primary: string; secondary?: string } {
  const row = labels[taskId];
  if (!row) {
    // T#######: never an id on Home.
    return { primary: "Task" };
  }
  return { primary: row.short_id, secondary: row.title };
}

export function HomeBriefEscalationsSection({
  section,
  postmortem,
  taskLabels,
  isAdmin = false,
}: {
  section: HomeBriefSection;
  postmortem: EscalationPostmortemData | null;
  taskLabels: Record<string, HomeTaskLabel>;
  /** Admins link to the full /escalations list (admin-only page). */
  isAdmin?: boolean;
}) {
  const briefCounts = countsOf(section);
  const counts = postmortem
    ? {
        received: postmortem.received,
        resolved: postmortem.resolved,
        reopened: postmortem.reopened,
        still_blocked: postmortem.still_blocked,
        resumed: postmortem.resumed,
      }
    : briefCounts;

  const hasCounts = COUNT_LABELS.some(([key]) => (counts[key as PostmortemCountKey] ?? 0) > 0);
  const recurring = homeListPreview(postmortem?.recurring ?? []).rows;
  // T#######: newest first (open first), number + title, state + PT time; 5 rows.
  const escalationRows = homeListPreview(
    homeEscalationRows(section.items, section.source_ids, taskLabels),
  ).rows;
  const link = escalationsLink(isAdmin);
  const hasRecurring = recurring.length > 0;
  const hasEscalationRows = section.source_ids.length > 0;
  const hasActivity = hasCounts || hasRecurring || hasEscalationRows;
  const showSection = section.unavailable || hasActivity;

  if (!showSection) return null;

  return (
    <HomeBriefSectionShell
      title="Escalations (7 days)"
      href={link.href}
      linkLabel={link.label}
      section={section}
      unavailableLabel="Escalations"
      testId="home-brief-escalations"
    >
      {hasCounts ? (
        <div className={styles.goalStats}>
          {COUNT_LABELS.map(([key, label]) => (
            <span key={key}>
              {label}: {counts[key as PostmortemCountKey] ?? 0}
            </span>
          ))}
        </div>
      ) : null}
      {postmortem ? (
        <div className={styles.goalStats}>
          <span>Waiting on people: {formatDurationMs(postmortem.waiting_on_people_ms)}</span>
          <span>Waiting on system: {formatDurationMs(postmortem.waiting_on_system_ms)}</span>
        </div>
      ) : null}
      {hasEscalationRows && escalationRows.length > 0 ? (
        <ul className={styles.sinceList} data-testid="home-brief-escalation-rows">
          {escalationRows.map((row) => {
            const meta = [row.state, row.when].filter(Boolean).join(" · ");
            const body = (
              <span className={styles.rowText}>
                <span className={styles.sinceTaskLine}>{row.line}</span>
                {meta ? <span className={styles.rowMeta}>{meta}</span> : null}
              </span>
            );
            return (
              <li key={row.key}>
                {row.taskId ? (
                  <HomeTaskLink
                    taskId={row.taskId}
                    href={taskPinHref(row.taskId)}
                    className={styles.sinceRow}
                    title={`Open ${row.line}`}
                  >
                    {body}
                  </HomeTaskLink>
                ) : (
                  <div className={styles.sinceRow}>{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      {hasRecurring ? (
        <ul className={styles.list} data-testid="home-brief-escalations-recurring">
          {recurring.map((row) => {
            const { primary, secondary } = taskRowLabel(row.parent_task_id, taskLabels);
            return (
              <li key={row.parent_task_id}>
                <Link
                  href={`?open=tasks:${encodeURIComponent(row.parent_task_id)}`}
                  className={styles.row}
                >
                  <span className={styles.rowText}>
                    <span className={styles.rowTitle}>
                      {primary}
                      {secondary ? ` · ${secondary}` : ""}
                    </span>
                    <span className={styles.rowMeta}>
                      {row.escalation_count} escalations on same parent task
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
      {!section.unavailable &&
      !hasCounts &&
      !hasRecurring &&
      !hasEscalationRows ? (
        <p className={styles.empty}>No escalations in the last 7 days.</p>
      ) : null}
    </HomeBriefSectionShell>
  );
}