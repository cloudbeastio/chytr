"use client";

import Link from "next/link";
import { useEffect, type ReactNode } from "react";
import { seedNavItems, useNavItems } from "@/components/navItemsStore";
import { isSamePageRecordHref, type NavLink } from "@/lib/navPrefs";
import styles from "./GooseHomeQuickAccess.module.css";

/**
 * T####### — mobile home (and narrow viewports): Pinned + Recent jump lists
 * and a History link, sharing navItemsStore with the desktop rail.
 */
export function GooseHomeQuickAccess({
  enabled,
  userId,
  pins,
}: {
  enabled: boolean;
  userId: string;
  pins: unknown;
}) {
  useEffect(() => {
    seedNavItems({ enabled, userId, pins });
  }, [enabled, userId, pins]);

  if (!enabled) return null;

  return <GooseHomeQuickAccessLists />;
}

function GooseHomeQuickAccessLists() {
  const { pins, recents } = useNavItems();
  const pinnedHrefs = new Set(pins.map((p) => p.href));
  const recentOnly = recents.filter((r) => !pinnedHrefs.has(r.href));

  return (
    <div className={styles.wrap} data-testid="home-quick-access">
      <QuickSection title="Pinned" empty="Pin a desk or record from its drawer." items={pins} />
      <QuickSection
        title="Recent"
        empty="Pages and records you open show up here."
        items={recentOnly}
        footer={
          <Link href="/history" className={styles.historyLink}>
            Full history
          </Link>
        }
      />
    </div>
  );
}

function QuickSection({
  title,
  empty,
  items,
  footer,
}: {
  title: string;
  empty: string;
  items: NavLink[];
  footer?: ReactNode;
}) {
  return (
    <section className={styles.section} aria-label={title}>
      <div className={styles.head}>
        <h2 className={styles.title}>{title}</h2>
        {footer}
      </div>
      {items.length === 0 ? (
        <p className={styles.empty}>{empty}</p>
      ) : (
        <ul className={styles.list}>
          {items.map((item) => (
            <li key={item.href}>
              <Link
                href={item.href}
                className={styles.row}
                title={item.label}
                onClick={(e) => {
                  if (
                    typeof window !== "undefined" &&
                    isSamePageRecordHref(item.href, window.location.pathname)
                  ) {
                    e.preventDefault();
                    window.history.pushState({ __drawer: true }, "", item.href);
                    window.dispatchEvent(new PopStateEvent("popstate"));
                  }
                }}
              >
                <span className={styles.initial} aria-hidden>
                  {item.label.trim().charAt(0).toUpperCase() || "•"}
                </span>
                <span className={styles.label}>{item.label}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}