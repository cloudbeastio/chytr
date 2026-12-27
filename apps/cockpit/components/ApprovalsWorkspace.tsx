"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  ApprovalsList,
  type ApprovalsListHandle,
  type ApprovalsMode,
  type ApprovalsTab,
} from "@/components/ApprovalsList";
import {
  ApprovalsHistory,
  type ApprovalsHistoryHandle,
  type HistoryOutcomeFilter,
} from "@/components/approvals/ApprovalsHistory";
import { loadDeskMap, type DeskInfo } from "@/components/approvals/deskMap";
import { DomainFilter } from "@/components/DomainFilter";
import { IconFilter, IconHistory } from "@/components/gooseIcons";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { useGooseOptional } from "@/components/goose/GooseProvider";
import { isDashApprovalStatus } from "@/lib/approvalDashStatus";
import type { Domain } from "@/lib/domain";

/**
 * Approvals — compact decision queue (T#######, the operator 2026-12-26).
 *
 * Full-width Review (default) / Waiting / History tabs with scoped counts,
 * search and a desk filter. Review and Waiting show the queue beside one
 * decision (or Focus on it); History is a read-only list. Existing deep links
 * keep working: `?view=deck|list` (deck → Focus, list → queue, remembered in
 * localStorage), `?approval=` / `?card=` (opens that decision, or the History
 * row / record drawer when it is already decided), `?desk=` and `?status=`
 * (approved | backlog | rejected → History with that outcome; open → Review).
 *
 * T####### (the operator, 2026-12-26): the History tab is a clock icon only — no word,
 * no count — and takes just the width it needs; Review and Waiting share the
 * rest with their labels and counts. History loads on its first open.
 *
 * At phone width (<= 899px) the filter bar (search, desk, outcome, domain) is
 * collapsed by default on every tab; a Filter button beside Refresh opens it
 * and shows how many filters are active, so none is hidden silently. Filters
 * stay applied while collapsed; "Clear filters" resets them (incl. ?desk= and
 * ?status=). Above that width the bar is always shown and the button hidden.
 * The open state is not remembered between visits.
 */

/** Legacy view names in the URL (`?view=`) — kept for deep links. */
export type ApprovalsView = "deck" | "list";
type WorkspaceTab = ApprovalsTab | "history";

const VIEW_STORAGE_KEY = "cockpit.approvals.view";
const VALID_VIEWS = new Set<ApprovalsView>(["deck", "list"]);
const VALID_TABS = new Set<WorkspaceTab>(["review", "waiting", "history"]);

function parseView(raw: string | null | undefined): ApprovalsView | null {
  if (!raw) return null;
  return VALID_VIEWS.has(raw as ApprovalsView) ? (raw as ApprovalsView) : null;
}

function readStoredView(): ApprovalsView | null {
  try {
    return parseView(localStorage.getItem(VIEW_STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeStoredView(view: ApprovalsView) {
  try {
    localStorage.setItem(VIEW_STORAGE_KEY, view);
  } catch {
    /* ignore quota / private mode */
  }
}

const modeOf = (v: ApprovalsView): ApprovalsMode => (v === "deck" ? "focus" : "queue");
const viewOf = (m: ApprovalsMode): ApprovalsView => (m === "focus" ? "deck" : "list");

function tabFromParams(sp: URLSearchParams): WorkspaceTab {
  const t = sp.get("tab") as WorkspaceTab | null;
  if (t && VALID_TABS.has(t)) return t;
  const s = sp.get("status");
  if (isDashApprovalStatus(s) && s !== "open") return "history";
  return "review";
}

function outcomeFromParams(sp: URLSearchParams): HistoryOutcomeFilter {
  const s = sp.get("status");
  return isDashApprovalStatus(s) && s !== "open" ? s : "all";
}

function fmtCount(n: number | null | undefined): string {
  return n == null ? "…" : String(n);
}

export function ApprovalsWorkspace({
  initialView = "list",
}: {
  /** Server-known default from the URL (or `/deck` redirect). */
  initialView?: ApprovalsView;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const drawer = useEntityDrawerOptional();

  const [mode, setMode] = useState<ApprovalsMode>(modeOf(initialView));
  const [tab, setTab] = useState<WorkspaceTab>(() =>
    tabFromParams(new URLSearchParams(searchParams.toString())),
  );
  const [search, setSearch] = useState("");
  const [desk, setDesk] = useState<string | null>(searchParams.get("desk"));
  const [domain, setDomain] = useState<"all" | Domain>("all");
  const [outcome, setOutcome] = useState<HistoryOutcomeFilter>(() =>
    outcomeFromParams(new URLSearchParams(searchParams.toString())),
  );
  const [deskMap, setDeskMap] = useState<Map<string, DeskInfo> | null>(null);
  const [desks, setDesks] = useState<Array<{ project_id: string | null; desk_name: string }>>([]);
  const [deskError, setDeskError] = useState<string | null>(null);
  const [counts, setCounts] = useState<{ review: number; waiting: number } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const [historyFocusId, setHistoryFocusId] = useState<string | null>(null);
  const listRef = useRef<ApprovalsListHandle>(null);
  const historyRef = useRef<ApprovalsHistoryHandle>(null);
  const deepLinkId = searchParams.get("approval") || searchParams.get("card") || null;
  // T#######: failed Goose threads surface here (New UI only). The summary is
  // the provider's own poll; opening a thread opens the page sheet on it.
  const goose = useGooseOptional();
  const failedThreads = goose?.enabled ? (goose.summary?.failed ?? []) : [];

  /** Write a set of params to the URL in place (back/forward friendly). */
  const replaceParams = useCallback(
    (patch: Record<string, string | null>) => {
      // Read the live URL, not the render-time snapshot: two quick changes
      // (Esc then a tab click) must not overwrite each other.
      const params = new URLSearchParams(
        typeof window !== "undefined" ? window.location.search : searchParams.toString(),
      );
      for (const [k, v] of Object.entries(patch)) {
        if (v == null || v === "") params.delete(k);
        else params.set(k, v);
      }
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  // Hydrate the remembered mode: URL wins, else last stored, else initialView.
  useEffect(() => {
    const fromUrl = parseView(searchParams.get("view"));
    if (fromUrl) {
      setMode(modeOf(fromUrl));
      writeStoredView(fromUrl);
      return;
    }
    const stored = readStoredView();
    if (stored && stored !== initialView) {
      setMode(modeOf(stored));
      replaceParams({ view: stored });
    }
    // One-shot hydrate on mount; URL changes handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Back/forward: keep state in step with ?view= / ?tab= / ?status= / ?desk=.
  useEffect(() => {
    const sp = new URLSearchParams(searchParams.toString());
    const v = parseView(sp.get("view"));
    if (v) setMode((m) => (m === modeOf(v) ? m : modeOf(v)));
    const t = tabFromParams(sp);
    setTab((cur) => (cur === t ? cur : t));
    const o = outcomeFromParams(sp);
    setOutcome((cur) => (cur === o ? cur : o));
    const d = sp.get("desk");
    setDesk((cur) => (cur === d ? cur : d));
  }, [searchParams]);

  const loadDesks = useCallback(async () => {
    try {
      const res = await loadDeskMap();
      setDeskMap(res.map);
      setDesks(res.desks);
      setDeskError(null);
    } catch (e) {
      setDeskError(e instanceof Error ? e.message : String(e));
      setDeskMap((prev) => prev ?? new Map());
    }
  }, []);

  useEffect(() => {
    void loadDesks();
  }, [loadDesks]);

  const selectTab = useCallback(
    (next: WorkspaceTab) => {
      setTab(next);
      replaceParams({
        tab: next === "review" ? null : next,
        // ?status= describes History's outcome filter; leaving History drops it.
        status: next === "history" && outcome !== "all" ? outcome : null,
      });
    },
    [replaceParams, outcome],
  );

  const selectMode = useCallback(
    (next: ApprovalsMode) => {
      setMode(next);
      const v = viewOf(next);
      writeStoredView(v);
      replaceParams({ view: v });
    },
    [replaceParams],
  );

  const selectDesk = useCallback(
    (next: string | null) => {
      setDesk(next);
      replaceParams({ desk: next });
    },
    [replaceParams],
  );

  const selectOutcome = useCallback(
    (next: HistoryOutcomeFilter) => {
      setOutcome(next);
      replaceParams({ status: next === "all" ? null : next });
    },
    [replaceParams],
  );

  const onListTab = useCallback(
    (t: ApprovalsTab) => {
      setTab(t);
      replaceParams({ tab: t === "review" ? null : t });
    },
    [replaceParams],
  );

  // A deep link to an approval that is not pending: show it expanded in
  // History. If History does not list it either, open its record — the drawer
  // reads any status (T#######).
  const onDeepLinkMiss = useCallback(
    (id: string) => {
      setHistoryFocusId(id);
      setTab("history");
      replaceParams({ tab: "history" });
    },
    [replaceParams],
  );
  const onHistoryFocusMiss = useCallback(
    (id: string) => {
      drawer?.openEntity("approvals", id);
    },
    [drawer],
  );

  const onCounts = useCallback(
    (c: { review: number; waiting: number } | null) => setCounts(c),
    [],
  );

  // Refresh re-runs each surface's own load() — exactly what a reload sees
  // (the operator, 2026-09-23 — T#######).
  const handleRefresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await Promise.all([
        listRef.current?.refresh(),
        historyRef.current?.refresh(),
        loadDesks(),
      ]);
    } finally {
      setRefreshing(false);
    }
  }, [refreshing, loadDesks]);

  const tabs: Array<{ id: ApprovalsTab; label: string; count: string }> = [
    { id: "review", label: "Review", count: fmtCount(counts?.review) },
    { id: "waiting", label: "Waiting", count: fmtCount(counts?.waiting) },
  ];

  // Every active filter counts once, so a collapsed bar never hides one.
  const activeFilterCount =
    (search.trim() ? 1 : 0) +
    (desk ? 1 : 0) +
    (domain !== "all" ? 1 : 0) +
    (tab === "history" && outcome !== "all" ? 1 : 0);

  const clearFilters = useCallback(() => {
    setSearch("");
    setDesk(null);
    setDomain("all");
    setOutcome("all");
    replaceParams({ desk: null, status: null });
  }, [replaceParams]);

  // History's "Search" link: open the bar and put the cursor in the search box.
  const openSearch = useCallback(() => {
    setFiltersOpen(true);
    window.requestAnimationFrame(() => searchRef.current?.focus());
  }, []);

  const deskKnown = desk == null || desk === "none" || desks.some((d) => d.project_id === desk);

  return (
    <div className="aq-page">
      <div className="aq-head">
        <h1>Approvals</h1>
        <div className="aq-head-actions">
          <button
            type="button"
            className="btn btn-tiny"
            disabled={refreshing}
            aria-label="Refresh approvals"
            onClick={() => void handleRefresh()}
          >
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
          <button
            type="button"
            className="btn btn-tiny aq-filter-toggle"
            aria-expanded={filtersOpen}
            aria-controls="aq-filter-panel"
            onClick={() => setFiltersOpen((v) => !v)}
            data-testid="approvals-filter-toggle"
          >
            <IconFilter size={15} />
            <span>Filter</span>
            {activeFilterCount > 0 ? (
              <span className="tb-fcount" aria-label={`${activeFilterCount} active`}>
                {activeFilterCount}
              </span>
            ) : null}
          </button>
        </div>
      </div>

      <div className="aq-tabs" role="tablist" aria-label="Approvals">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`aq-tab-${t.id}`}
            aria-selected={tab === t.id}
            className={tab === t.id ? "is-on" : undefined}
            onClick={() => selectTab(t.id)}
          >
            {t.label} <span className="aq-tab-count">{t.count}</span>
          </button>
        ))}
        <button
          type="button"
          role="tab"
          id="aq-tab-history"
          aria-selected={tab === "history"}
          aria-label="History"
          title="History"
          className={`aq-tab-icon${tab === "history" ? " is-on" : ""}`}
          onClick={() => selectTab("history")}
        >
          <IconHistory size={18} />
        </button>
      </div>

      <div
        className={`aq-toolbar${filtersOpen ? " is-open" : ""}`}
        id="aq-filter-panel"
        data-testid="approvals-filters"
      >
        <input
          ref={searchRef}
          type="search"
          className="aq-search"
          placeholder={tab === "history" ? "Search decisions and notes" : "Search approvals"}
          aria-label="Search approvals"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="aq-select"
          aria-label="Desk"
          value={desk ?? ""}
          onChange={(e) => selectDesk(e.target.value || null)}
        >
          <option value="">All desks</option>
          {desks
            .filter((d) => d.project_id)
            .map((d) => (
              <option key={d.project_id as string} value={d.project_id as string}>
                {d.desk_name}
              </option>
            ))}
          <option value="none">No desk</option>
          {!deskKnown ? <option value={desk as string}>Desk {desk}</option> : null}
        </select>
        {tab === "history" ? (
          <select
            className="aq-select"
            aria-label="Outcome"
            value={outcome}
            onChange={(e) => selectOutcome(e.target.value as HistoryOutcomeFilter)}
          >
            <option value="all">All outcomes</option>
            <option value="approved">Approved / started</option>
            <option value="backlog">Kept in backlog / dismissed</option>
            <option value="rejected">Rejected / cancelled</option>
          </select>
        ) : null}
        <DomainFilter value={domain} onChange={setDomain} />
        {activeFilterCount > 0 ? (
          <button type="button" className="btn btn-tiny" onClick={clearFilters}>
            Clear filters
          </button>
        ) : null}
      </div>

      {deskError ? (
        <p className="error-inline" role="alert">
          Desk names unavailable: {deskError}
        </p>
      ) : null}

      {failedThreads.length > 0 && goose ? (
        <div className="warn-banner" role="status" data-testid="goose-failed-threads">
          {failedThreads.length === 1
            ? "1 Goose thread failed"
            : `${failedThreads.length} Goose threads failed`}
          {": "}
          {failedThreads.slice(0, 3).map((t, i) => (
            <span key={t.thread_id}>
              {i > 0 ? ", " : ""}
              <button
                type="button"
                className="btn-link"
                title={t.reason ? `Failed: ${t.reason}` : "Open this thread in Goose"}
                onClick={() => {
                  goose.openThread(t.thread_id);
                  goose.setMode("page", { kind: "route", route: "/approvals" }, "open");
                }}
              >
                {t.title}
              </button>
            </span>
          ))}
          {failedThreads.length > 3 ? ` and ${failedThreads.length - 3} more` : ""}
        </div>
      ) : null}

      <div role="tabpanel" aria-labelledby={`aq-tab-${tab}`}>
        <ApprovalsList
          embedded
          ref={listRef}
          active={tab !== "history"}
          tab={tab === "waiting" ? "waiting" : "review"}
          mode={mode}
          onModeChange={selectMode}
          search={search}
          desk={desk}
          domain={domain}
          deskMap={deskMap}
          onCounts={onCounts}
          deepLinkId={deepLinkId}
          onTabChange={onListTab}
          onDeepLinkMiss={onDeepLinkMiss}
        />
        <ApprovalsHistory
          ref={historyRef}
          active={tab === "history"}
          search={search}
          desk={desk}
          domain={domain}
          outcome={outcome}
          deskMap={deskMap}
          focusId={historyFocusId}
          onOpenSearch={openSearch}
          onFocusMiss={onHistoryFocusMiss}
        />
      </div>
    </div>
  );
}
