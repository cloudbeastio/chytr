import Link from "next/link";
import type { HomeBriefSection } from "@/lib/homeBriefTypes";
import { homeListPreview } from "@/lib/homeView";
import { HomeBriefSectionShell } from "./HomeBriefSectionShell";
import styles from "./GooseHome.module.css";

function healthLabel(item: Record<string, unknown>): string {
  const h = item.health;
  if (typeof h === "object" && h !== null && !Array.isArray(h)) {
    const label = (h as Record<string, unknown>).label;
    if (typeof label === "string") return label.replace(/_/g, " ");
  }
  return "at risk";
}

export function HomeBriefGoalsAtRiskSection({
  section,
}: {
  section: HomeBriefSection;
}) {
  return (
    <HomeBriefSectionShell
      title="Goals at risk"
      href="/desks?view=portfolio"
      linkLabel="Portfolio"
      section={section}
      unavailableLabel="Goals at risk"
      testId="home-brief-goals"
    >
      <ul className={styles.list}>
        {homeListPreview(section.items).rows.map((item, i) => {
          const projectId =
            typeof item.project_id === "string"
              ? item.project_id
              : section.source_ids[i];
          if (!projectId) return null;
          const name =
            typeof item.name === "string" && item.name.trim()
              ? item.name
              : "Project";
          return (
            <li key={projectId}>
              <Link href={`/desks/${projectId}`} className={styles.row}>
                <span className={styles.rowText}>
                  <span className={styles.rowTitle}>{name}</span>
                  <span className={styles.rowMeta}>{healthLabel(item)}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </HomeBriefSectionShell>
  );
}