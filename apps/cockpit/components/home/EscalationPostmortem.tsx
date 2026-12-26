import Link from "next/link";
import type { EscalationPostmortemData } from "@/lib/homeData";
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

function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0m";
  const totalMin = Math.round(ms / 60_000);
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function EscalationPostmortem({ data }: { data: EscalationPostmortemData | null }) {
  if (!data) return null;

  const hasCounts = COUNT_LABELS.some(([key]) => (data[key] ?? 0) > 0);
  const recurring = (data.recurring ?? []).slice(0, 5);
  const hasRecurring = recurring.length > 0;

  if (!hasCounts && !hasRecurring) {
    return (
      <section aria-label="Escalations postmortem" data-testid="home-escalation-postmortem">
        <div className={styles.sectionHead}>
          <h2 className={styles.sectionTitle}>Escalations, last 7 days</h2>
        </div>
        <p className={styles.empty}>No escalations in the last 7 days.</p>
      </section>
    );
  }

  return (
    <section aria-label="Escalations postmortem" data-testid="home-escalation-postmortem">
      <div className={styles.sectionHead}>
        <h2 className={styles.sectionTitle}>Escalations, last 7 days</h2>
      </div>
      <div className={styles.goalStats}>
        {COUNT_LABELS.map(([key, label]) => (
          <span key={key}>
            {label}: {data[key] ?? 0}
          </span>
        ))}
      </div>
      <div className={styles.goalStats}>
        <span>Waiting on people: {formatDurationMs(data.waiting_on_people_ms)}</span>
        <span>Waiting on system: {formatDurationMs(data.waiting_on_system_ms)}</span>
      </div>
      {hasRecurring ? (
        <ul className={styles.list}>
          {recurring.map((row) => (
            <li key={row.parent_task_id}>
              <Link
                href={`?open=tasks:${encodeURIComponent(row.parent_task_id)}`}
                className={styles.row}
              >
                <span className={styles.rowTitle}>
                  {row.escalation_count} escalations on same parent task
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}