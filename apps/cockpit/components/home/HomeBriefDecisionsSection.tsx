import Link from "next/link";
import { decisionsLinkLabel, decisionsPreview, itemTypeLabel } from "@/lib/homeView";
import type { HomeBriefSection } from "@/lib/homeBriefTypes";
import { HomeBriefSectionShell } from "./HomeBriefSectionShell";
import styles from "./GooseHome.module.css";

function titleOf(item: Record<string, unknown>): string {
  if (typeof item.title === "string" && item.title.trim()) return item.title;
  if (typeof item.item_type === "string") return itemTypeLabel(item.item_type);
  return "Decision";
}

// T#######: the one decisions section on Home (Priorities was a duplicate).
// Inbox order, top 5; the link names the true total when there are more.
export function HomeBriefDecisionsSection({
  section,
}: {
  section: HomeBriefSection;
}) {
  const { rows, total } = decisionsPreview(section.items);
  return (
    <HomeBriefSectionShell
      title="Decisions"
      href="/approvals"
      linkLabel={decisionsLinkLabel(total)}
      section={section}
      unavailableLabel="Decisions"
      testId="home-brief-decisions"
    >
      <ul className={styles.list}>
        {rows.map((item, i) => {
          const id =
            typeof item.id === "string"
              ? item.id
              : section.source_ids[i] ?? `row-${i}`;
          return (
            <li key={id}>
              <Link
                href={`/approvals?approval=${encodeURIComponent(id)}`}
                className={styles.row}
                data-approval-id={id}
              >
                <span className={styles.rowText}>
                  <span className={styles.rowTitle}>{titleOf(item)}</span>
                  {typeof item.item_type === "string" ? (
                    <span className={styles.rowMeta}>
                      {itemTypeLabel(item.item_type)}
                    </span>
                  ) : null}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </HomeBriefSectionShell>
  );
}
