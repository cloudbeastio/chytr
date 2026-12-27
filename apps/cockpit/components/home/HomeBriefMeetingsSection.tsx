import { HomeRecordLink } from "@/components/home/HomeTaskLink";
import type { HomeBriefSection } from "@/lib/homeBriefTypes";
import { homeListPreview } from "@/lib/homeView";
import { HomeBriefSectionShell } from "./HomeBriefSectionShell";
import styles from "./GooseHome.module.css";

function ptLabel(item: Record<string, unknown>): string {
  if (typeof item.date_pt === "string" && item.date_pt) return item.date_pt;
  return "";
}

export function HomeBriefMeetingsSection({
  section,
}: {
  section: HomeBriefSection;
}) {
  return (
    <HomeBriefSectionShell
      title="Meetings & briefs"
      href="/timeline"
      linkLabel="Timeline"
      section={section}
      unavailableLabel="Meetings"
      testId="home-brief-meetings"
    >
      <ul className={styles.list}>
        {homeListPreview(section.items).rows.map((item, i) => {
          const id =
            typeof item.id === "string"
              ? item.id
              : section.source_ids[i] ?? `row-${i}`;
          const title =
            typeof item.title === "string" && item.title.trim()
              ? item.title
              : "Brief";
          const meta = [
            ptLabel(item),
            typeof item.status === "string" ? item.status : null,
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <li key={id}>
              <HomeRecordLink table="briefs" id={id} className={styles.row}>
                <span className={styles.rowText}>
                  <span className={styles.rowTitle}>{title}</span>
                  {meta ? <span className={styles.rowMeta}>{meta}</span> : null}
                </span>
              </HomeRecordLink>
            </li>
          );
        })}
      </ul>
    </HomeBriefSectionShell>
  );
}