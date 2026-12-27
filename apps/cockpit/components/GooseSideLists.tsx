"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import {
  removeRecent,
  togglePinned,
  useNavItems,
} from "@/components/navItemsStore";
import { displayNavLabel, isSamePageRecordHref, type NavLink } from "@/lib/navPrefs";

/**
 * New UI sidebar: Pinned, then Recent (T####### follow-up, the operator 2026-12-17:
 * "pinned spaces/desks so we can quickly get to items", "recent items so I
 * can get back to records/pages I was recently viewing"). Pin a desk or any
 * record from the drawer's Pin button, or a recent item from its pin icon.
 * Rendered only inside the New UI rail.
 */
export function GooseSideLists({
  currentHref,
  onNavigate,
}: {
  currentHref: string;
  onNavigate: () => void;
}) {
  const { pins, recents } = useNavItems();
  const pinnedHrefs = new Set(pins.map((p) => p.href));
  // A recent that is already pinned would just repeat the line above it.
  const recentOnly = recents.filter((r) => !pinnedHrefs.has(r.href));

  return (
    <>
      <SideList
        title="Pinned"
        empty="Pin a desk or record from its drawer."
        items={pins}
        currentHref={currentHref}
        onNavigate={onNavigate}
        action={(item) => ({
          label: `Unpin ${displayNavLabel(item)}`,
          glyph: "×",
          run: () => void togglePinned(item),
        })}
      />
      <SideList
        title="Recent"
        titleExtra={
          <Link href="/history" className="goose-side-history-link" onClick={onNavigate}>
            History
          </Link>
        }
        empty="Pages and records you open show up here."
        items={recentOnly}
        currentHref={currentHref}
        onNavigate={onNavigate}
        action={(item) => ({
          label: `Pin ${displayNavLabel(item)}`,
          glyph: "+",
          run: () => void togglePinned(item),
        })}
        secondary={(item) => ({
          label: `Remove ${displayNavLabel(item)} from recent`,
          run: () => removeRecent(item.href),
        })}
      />
    </>
  );
}

function SideList({
  title,
  titleExtra,
  empty,
  items,
  currentHref,
  onNavigate,
  action,
  secondary,
}: {
  title: string;
  titleExtra?: ReactNode;
  empty: string;
  items: NavLink[];
  currentHref: string;
  onNavigate: () => void;
  action: (item: NavLink) => { label: string; glyph: string; run: () => void };
  secondary?: (item: NavLink) => { label: string; run: () => void };
}) {
  return (
    <section className="goose-side-list" aria-label={title}>
      <div className="goose-side-title-row">
        <h3 className="goose-side-title">{title}</h3>
        {titleExtra}
      </div>
      {items.length === 0 ? (
        <p className="goose-side-empty">{empty}</p>
      ) : (
        <ul>
          {items.map((item) => {
            const a = action(item);
            const b = secondary?.(item);
            const active = item.href === currentHref;
            return (
              <li key={item.href} className="goose-side-item">
                <Link
                  href={item.href}
                  className={active ? "active" : undefined}
                  aria-current={active ? "page" : undefined}
                  title={displayNavLabel(item)}
                  onClick={(e) => {
                    // A record on the page already open: the route does not
                    // change, so open the drawer in place the way the
                    // browser's Back/Forward does (EntityDrawerProvider
                    // listens for popstate).
                    if (isSamePageRecordHref(item.href, window.location.pathname)) {
                      e.preventDefault();
                      window.history.pushState({ __drawer: true }, "", item.href);
                      window.dispatchEvent(new PopStateEvent("popstate"));
                    }
                    onNavigate();
                  }}
                >
                  <span className="goose-side-initial" aria-hidden>
                    {displayNavLabel(item).trim().charAt(0).toUpperCase() || "•"}
                  </span>
                  <span className="goose-side-label">{displayNavLabel(item)}</span>
                </Link>
                <span className="goose-side-actions">
                  {b ? (
                    <button
                      type="button"
                      className="goose-side-action"
                      aria-label={b.label}
                      title={b.label}
                      onClick={b.run}
                    >
                      ×
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="goose-side-action"
                    aria-label={a.label}
                    title={a.label}
                    onClick={a.run}
                  >
                    {a.glyph}
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
