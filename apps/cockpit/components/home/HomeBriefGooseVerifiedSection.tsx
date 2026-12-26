import type { HomeBriefSection } from "@/lib/homeBriefTypes";
import { HomeBriefSectionShell } from "./HomeBriefSectionShell";
import styles from "./GooseHome.module.css";

export function HomeBriefGooseVerifiedSection({
  section,
}: {
  section: HomeBriefSection;
}) {
  return (
    <HomeBriefSectionShell
      title="Goose verified"
      section={section}
      unavailableLabel="Verified actions"
      testId="home-brief-goose-verified"
    >
      <ul className={styles.list}>
        {section.items.map((item, i) => {
          const id =
            typeof item.id === "string"
              ? item.id
              : section.source_ids[i] ?? `row-${i}`;
          const outcome =
            typeof item.outcome === "string" ? item.outcome : "verified";
          return (
            <li key={id}>
              <span className={styles.row}>
                <span className={styles.rowText}>
                  <span className={styles.rowTitle}>{outcome}</span>
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </HomeBriefSectionShell>
  );
}