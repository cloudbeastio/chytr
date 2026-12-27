"use client";

import Link from "next/link";
import { useEffect } from "react";
import { seedNavItems, useNavItems } from "@/components/navItemsStore";
import { displayNavLabel, isSamePageRecordHref } from "@/lib/navPrefs";
import styles from "./NavHistoryView.module.css";

function formatWhen(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function NavHistoryView({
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

  const { history, pins: pinned } = useNavItems();

  return (
    <div className={styles.page} data-testid="nav-history">
      <header className={styles.header}>
        <h1 className={styles.h1}>History</h1>
        <p className={styles.sub}>
          Everything you opened in Cockpit on this browser, newest first.
        </p>
      </header>
      {/* T#######: Home's Pinned list shows 5 and links here, so the full
          pinned list lives on this page. */}
      {pinned.length > 0 ? (
        <section aria-label="Pinned" data-testid="nav-history-pinned">
          <h2 className={styles.sub}>Pinned ({pinned.length})</h2>
          <ul className={styles.list}>
            {pinned.map((pin) => (
              <li key={pin.href}>
                <Link
                  href={pin.href}
                  className={styles.row}
                  onClick={(e) => {
                    if (
                      typeof window !== "undefined" &&
                      isSamePageRecordHref(pin.href, window.location.pathname)
                    ) {
                      e.preventDefault();
                      window.history.pushState({ __drawer: true }, "", pin.href);
                      window.dispatchEvent(new PopStateEvent("popstate"));
                    }
                  }}
                >
                  <span className={styles.label}>{displayNavLabel(pin)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {pinned.length > 0 ? <h2 className={styles.sub}>History</h2> : null}
      {history.length === 0 ? (
        <p className={styles.empty}>No views logged yet. Open a page or record to start.</p>
      ) : (
        <ul className={styles.list}>
          {history.map((entry, i) => (
            <li key={`${entry.at}:${entry.href}:${i}`}>
              <Link
                href={entry.href}
                className={styles.row}
                onClick={(e) => {
                  if (
                    typeof window !== "undefined" &&
                    isSamePageRecordHref(entry.href, window.location.pathname)
                  ) {
                    e.preventDefault();
                    window.history.pushState({ __drawer: true }, "", entry.href);
                    window.dispatchEvent(new PopStateEvent("popstate"));
                  }
                }}
              >
                <span className={styles.label}>{displayNavLabel(entry)}</span>
                <time className={styles.time} dateTime={entry.at}>
                  {formatWhen(entry.at)}
                </time>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}