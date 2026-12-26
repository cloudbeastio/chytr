import type { ReactNode } from "react";
import type { HomeBriefSection } from "@/lib/homeBriefTypes";
import styles from "./GooseHome.module.css";

export function HomeBriefUnavailableRow({ label }: { label: string }) {
  return (
    <p className={styles.empty} data-testid="home-brief-unavailable">
      {label} is temporarily unavailable.
    </p>
  );
}

export function HomeBriefSectionShell({
  title,
  href,
  linkLabel,
  section,
  unavailableLabel,
  testId,
  children,
}: {
  title: string;
  href?: string;
  linkLabel?: string;
  section: HomeBriefSection;
  unavailableLabel: string;
  testId: string;
  children: ReactNode;
}) {
  if (!section.unavailable && section.items.length === 0) return null;

  return (
    <section aria-label={title} data-testid={testId}>
      <div className={styles.sectionHead}>
        <h2 className={styles.sectionTitle}>{title}</h2>
        {href && linkLabel ? (
          <a href={href} className={styles.sectionLink}>
            {linkLabel}
          </a>
        ) : null}
      </div>
      {section.unavailable ? (
        <HomeBriefUnavailableRow label={unavailableLabel} />
      ) : (
        children
      )}
    </section>
  );
}