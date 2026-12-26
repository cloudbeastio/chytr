"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { EntityRef } from "@/components/EntityRef";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { apiGet } from "@/lib/api/client";
import { tableNoun } from "@/lib/navPrefs";
import { emitRelChange, relListPath } from "@/lib/relFilter";
import type { RelatedPayload, RelatedRef } from "@/lib/relatedReader";

/**
 * RelatedPanel (T#######, design §4.2) — the SAME two blocks at the end of
 * every drawer body, in the same order, for every record type:
 *
 *   1. "Belongs to"  — the record's parents, one line of `EntityRef`s.
 *   2. "Related"     — grouped sections (Work · People & orgs · Commercial ·
 *                      Automation · History), each `Label (count)` + up to 5
 *                      rows + "View all →".
 *
 * Group order is fixed across every type, so the eye learns it once. Empty
 * groups are hidden, and a "Not linked yet" footer names them — a missing
 * relation is visible rather than silent.
 *
 * This replaces `EntityRelatedLists`, `AccountRelatedLists`, the
 * `ProjectPanels` tab strip and the plain-text `RelatedWorkFooter`.
 */

function relTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const mins = Math.round((Date.now() - t) / 60000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h}h`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d}d`;
  const mo = Math.round(d / 30);
  return mo < 12 ? `${mo}mo` : `${Math.round(mo / 12)}y`;
}

function Row({ row }: { row: RelatedRef }) {
  const when = relTime(row.at);
  return (
    <li className="related-panel-row">
      <EntityRef
        table={row.table}
        id={row.id}
        label={row.label}
        externalHref={row.external_href}
        noGlyph
      />
      <span className="related-panel-meta">
        {row.status ? <span className="related-panel-status">{row.status}</span> : null}
        {when ? <span className="related-panel-when">{when}</span> : null}
      </span>
    </li>
  );
}

function Section({
  section,
  host,
}: {
  section: RelatedPayload["groups"][number]["sections"][number];
  host: { table: string; id: string };
}) {
  const [open, setOpen] = useState(true);
  const [rows, setRows] = useState(section.rows);
  const [expanding, setExpanding] = useState(false);
  const [expandError, setExpandError] = useState<string | null>(null);
  const more = section.count > rows.length;
  const noun = tableNoun(section.target).toLowerCase();
  const drawer = useEntityDrawerOptional();

  /**
   * §4.2: "View all" goes to the type's LIST page, pre-filtered to this host
   * via `?rel=`. The board resolves that param through the same reader this
   * panel used (`useRelFilter`), so the page it lands on shows exactly these
   * rows — not an unfiltered list, which would be the §4.1 dead end.
   *
   * A target type with no board that lists it (`relListPath` → null) has
   * nowhere honest to link, so that group keeps expanding in place instead.
   */
  const listHref = relListPath(section.target, host.table, host.id, section.key);

  async function expand() {
    setExpanding(true);
    setExpandError(null);
    try {
      const res = await apiGet<{ relation: { rows: typeof section.rows } }>(
        `/cockpit/api/related/${host.table}/${host.id}?rel=${encodeURIComponent(section.key)}&limit=100`,
      );
      setRows(res.relation?.rows ?? rows);
    } catch (e) {
      setExpandError(e instanceof Error ? e.message : String(e));
    } finally {
      setExpanding(false);
    }
  }

  return (
    <div className="related-panel-section" data-rel={section.key}>
      <button
        type="button"
        className="related-panel-section-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="related-panel-section-label">{section.label}</span>
        <span className="related-panel-count">{section.count}</span>
        <span className="related-panel-caret" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
      </button>
      {open ? (
        <>
          <ul className="related-panel-rows">
            {rows.map((r) => (
              <Row key={`${r.table}:${r.id}`} row={r} />
            ))}
          </ul>
          {more ? (
            listHref ? (
              <Link
                className="related-panel-more"
                href={listHref}
                data-rel-list={section.target}
                onClick={(e) => {
                  // A modified or non-primary click opens the list in a new
                  // tab or window; this tab is not navigating, so its drawer
                  // and its board must be left exactly as they are.
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                  // The drawer provider lives in the layout, so a query-only
                  // navigation leaves it mounted and this panel's own drawer
                  // would sit open over the list the user just asked to see.
                  drawer?.close();
                  // …and a board already on this pathname neither remounts nor
                  // hears a popstate, so it has to be told. See
                  // `REL_CHANGE_EVENT` in `lib/relFilter.ts`.
                  emitRelChange(listHref);
                }}
              >
                {`View all ${section.count} ${noun}s →`}
              </Link>
            ) : (
              <button
                type="button"
                className="related-panel-more"
                disabled={expanding}
                onClick={() => void expand()}
              >
                {expanding ? "Loading…" : `View all ${section.count} ${noun}s →`}
              </button>
            )
          ) : null}
          {expandError ? (
            <div className="related-panel-error">Could not load the rest: {expandError}</div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export function RelatedPanel({
  table,
  id,
  /** Rendered above the panel when the host has its own bespoke sections. */
  children,
}: {
  table: string;
  id: string;
  children?: React.ReactNode;
}) {
  const [data, setData] = useState<RelatedPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setError(null);
    try {
      const d = await apiGet<RelatedPayload>(`/cockpit/api/related/${table}/${id}`);
      setData(d);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [table, id]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void load().then(() => {
      if (cancelled) return;
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  // The drawer refresh tick must reach the panel too, or the Related block
  // keeps showing pre-edit counts after a write elsewhere in the drawer.
  useOnDrawerRefresh(load);

  if (loading && !data) {
    return <div className="related-panel related-panel-loading">Loading related records…</div>;
  }
  if (error) {
    return (
      <div className="related-panel related-panel-error">
        Related records unavailable: {error}
      </div>
    );
  }
  if (!data) return null;

  const hasAny = data.belongs_to.length > 0 || data.groups.length > 0;

  return (
    <div className="related-panel" data-testid="related-panel">
      {children}

      {data.belongs_to.length > 0 ? (
        <div className="related-panel-belongs">
          <span className="related-panel-belongs-label">Belongs to</span>
          <span className="related-panel-belongs-refs">
            {data.belongs_to.map((b) => (
              <span key={b.key} className="related-panel-belongs-item">
                <span className="related-panel-belongs-role">{b.label}</span>
                <EntityRef
                  table={b.ref.table}
                  id={b.ref.id}
                  label={b.ref.label}
                  externalHref={b.ref.external_href}
                />
              </span>
            ))}
          </span>
        </div>
      ) : null}

      {data.groups.map((g) => (
        <div key={g.key} className="related-panel-group">
          <div className="related-panel-group-label">{g.label}</div>
          {g.sections.map((s) => (
            <Section key={s.key} section={s} host={{ table, id }} />
          ))}
        </div>
      ))}

      {!hasAny ? <div className="related-panel-empty">No related records yet.</div> : null}

      {data.not_linked.length > 0 ? (
        <div className="related-panel-notlinked">
          Not linked yet: {data.not_linked.join(" · ")}
        </div>
      ) : null}
    </div>
  );
}
