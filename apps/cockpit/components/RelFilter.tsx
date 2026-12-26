"use client";

import { useCallback, useEffect, useState } from "react";
import { EntityRef } from "@/components/EntityRef";
import { apiGet } from "@/lib/api/client";
import {
  parseRelFilterValue,
  REL_CHANGE_EVENT,
  REL_FILTER_LIMIT,
  type RelChangeDetail,
  type RelFilterSpec,
} from "@/lib/relFilter";
import type { RelatedRef } from "@/lib/relatedReader";

/**
 * The board half of `?rel=` (T#######, design §4.2) — the hook every list page
 * uses to honour a "View all" link from a `RelatedPanel`.
 *
 * It calls the SAME reader the panel called, so the filtered list is the
 * panel's set by construction: one registry edge, one query, the LD/CB wall
 * applied once, server-side. See `lib/relFilter.ts` for why the board narrows
 * to an id set instead of re-expressing the edge as its own `.eq()`.
 */

export type RelFilterState = {
  /** Null when the URL carries no `rel=` — the board renders normally. */
  spec: RelFilterSpec | null;
  /** True from the first render that sees `rel=`, before the ids arrive. */
  active: boolean;
  loading: boolean;
  error: string | null;
  /** The related ids, or null while loading / when inactive. */
  ids: Set<string> | null;
  /** The edge's label on the host, e.g. "Tasks". */
  label: string | null;
  /** The reader's true count for the edge (post-wall), or null. */
  count: number | null;
  /** True when the edge has more rows than `REL_FILTER_LIMIT`. */
  truncated: boolean;
  /**
   * Narrows a board's rows to the related set.
   *
   * While a filter is active but unresolved this returns `[]`, never the full
   * list: flashing every row under a "related to X" heading would show the
   * user a list that is not what they clicked, which is the same lie as
   * landing them on an unfiltered page.
   */
  filterRows: <T>(rows: T[], idOf: (row: T) => string | null | undefined) => T[];
  clear: () => void;
};

const INACTIVE: Omit<RelFilterState, "filterRows" | "clear"> = {
  spec: null,
  active: false,
  loading: false,
  error: null,
  ids: null,
  label: null,
  count: null,
  truncated: false,
};

type RelationResponse = {
  relation?: {
    key: string;
    label: string;
    target: string;
    count: number;
    rows: RelatedRef[];
  };
};

/**
 * @param targetTable the type THIS board lists. A `rel=` naming a different
 *   target is ignored, so a stale or hand-edited link cannot make the accounts
 *   board silently render an empty list under a "related tasks" banner.
 */
export function useRelFilter(targetTable: string): RelFilterState {
  // Read the param from `window.location`, never the search-params hook. Every
  // board in this app reads query params this way on purpose: hooking
  // the search-params hook opts the page into a Suspense bailout and fails the
  // build on the statically-rendered routes. A "View all" that CHANGES page
  // remounts the board, so the mount-time read sees the new param;
  // `popstate` covers back/forward.
  const [raw, setRaw] = useState<string | null>(null);
  const [state, setState] = useState(INACTIVE);

  useEffect(() => {
    const read = () => setRaw(new URLSearchParams(window.location.search).get("rel"));
    read();
    // A "View all" that stays on this pathname does neither: no remount, no
    // popstate. `REL_CHANGE_EVENT` is how that navigation reaches the board
    // that is already on screen — see `lib/relFilter.ts`.
    const onRelChange = (e: Event) => {
      const detail = (e as CustomEvent<RelChangeDetail>).detail;
      // Compare against the CURRENT pathname: the event fires inside the click,
      // before the router moves, so this is the page the board is mounted on. A
      // destination elsewhere is someone else's board — reacting to it would
      // fetch an edge for a page about to unmount.
      if (!detail || detail.pathname !== window.location.pathname) return;
      setRaw(detail.rel);
    };
    window.addEventListener("popstate", read);
    window.addEventListener(REL_CHANGE_EVENT, onRelChange);
    return () => {
      window.removeEventListener("popstate", read);
      window.removeEventListener(REL_CHANGE_EVENT, onRelChange);
    };
  }, []);

  const spec = parseRelFilterValue(raw);
  const specKey = spec ? `${spec.hostTable}:${spec.hostId}:${spec.rel}` : "";

  // Keyed on the param STRING, not the parsed object: `spec` is rebuilt every
  // render, so an object dep would re-fire the fetch forever.
  useEffect(() => {
    const spec = parseRelFilterValue(specKey || null);
    if (!spec) {
      setState(INACTIVE);
      return;
    }
    let cancelled = false;
    setState({ ...INACTIVE, spec, active: true, loading: true });
    void (async () => {
      try {
        const res = await apiGet<RelationResponse>(
          `/cockpit/api/related/${encodeURIComponent(spec.hostTable)}/${encodeURIComponent(
            spec.hostId,
          )}?rel=${encodeURIComponent(spec.rel)}&limit=${REL_FILTER_LIMIT}`,
        );
        if (cancelled) return;
        const rel = res.relation;
        if (!rel) throw new Error("relation not found");
        if (rel.target !== targetTable) {
          // Not this board's type — behave as if there were no filter.
          setState(INACTIVE);
          return;
        }
        const ids = new Set(rel.rows.map((r) => String(r.id)));
        setState({
          spec,
          active: true,
          loading: false,
          error: null,
          ids,
          label: rel.label,
          count: rel.count,
          truncated: rel.count > ids.size,
        });
      } catch (e) {
        if (cancelled) return;
        setState({
          ...INACTIVE,
          spec,
          active: true,
          loading: false,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [specKey, targetTable]);

  const clear = useCallback(() => {
    const url = new URL(window.location.href);
    url.searchParams.delete("rel");
    // `replaceState` rather than `router.replace`: the board already holds the
    // full unfiltered set, so dropping the predicate is all that is needed —
    // a route push would refetch every row to show what is already in hand.
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    setRaw(null);
    setState(INACTIVE);
  }, []);

  const filterRows = useCallback(
    <T,>(rows: T[], idOf: (row: T) => string | null | undefined): T[] => {
      if (!state.active) return rows;
      if (!state.ids) return [];
      const ids = state.ids;
      return rows.filter((r) => {
        const id = idOf(r);
        return id != null && ids.has(String(id));
      });
    },
    [state.active, state.ids],
  );

  return { ...state, filterRows, clear };
}

/**
 * The banner a filtered board shows above its rows. It names the host as an
 * `EntityRef` (so the filter is itself a way back to the record), and it is
 * explicit when the board is showing fewer rows than the edge holds — a list
 * that is quietly short under a big count is the §7.3 "counts are true"
 * failure wearing a different hat.
 *
 * @param shown how many rows the board is actually rendering, after its own
 *   filters. Pass it; omitting it hides the honest-count line.
 */
export function RelFilterBanner({
  state,
  shown,
  noun,
}: {
  state: RelFilterState;
  shown?: number;
  noun?: string;
}) {
  if (!state.active || !state.spec) return null;
  const { spec } = state;
  const what = (state.label || noun || "records").toLowerCase();

  return (
    <div className="rel-filter-banner" data-testid="rel-filter-banner" role="status">
      <span className="rel-filter-banner-text">
        {state.loading ? (
          <>Loading {what} related to this record…</>
        ) : state.error ? (
          <>Could not load the related {what}: {state.error}</>
        ) : (
          <>
            Showing <strong>{state.label || noun || "related records"}</strong> of{" "}
            <EntityRef table={spec.hostTable} id={spec.hostId} noGlyph />
            {state.count != null ? <> · {state.count}</> : null}
          </>
        )}
      </span>
      {!state.loading && !state.error && state.truncated ? (
        <span className="rel-filter-banner-note">
          Showing the first {state.ids?.size ?? 0} of {state.count}. Open the record to see
          the rest.
        </span>
      ) : null}
      {!state.loading &&
      !state.error &&
      !state.truncated &&
      shown != null &&
      state.count != null &&
      shown < state.count ? (
        <span className="rel-filter-banner-note">
          {shown} of {state.count} shown — the rest are outside this page&apos;s own
          filters.
        </span>
      ) : null}
      <button type="button" className="rel-filter-banner-clear" onClick={state.clear}>
        Clear filter
      </button>
    </div>
  );
}
