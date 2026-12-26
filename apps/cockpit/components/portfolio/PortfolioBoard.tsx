"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { legacyBareOpenId } from "@/lib/deepLink";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { apiGet } from "@/lib/api/client";
import {
  formatHealthSummary,
  healthTone,
  type HealthTone,
} from "@/lib/portfolio/health";
import type {
  PortfolioHealthLabel,
  PortfolioListPayload,
  PortfolioRow,
  PortfolioTotals,
} from "@/lib/portfolio/types";

const SEARCH_DEBOUNCE_MS = 250;
const SCROLL_STORAGE_KEY = "cockpit.portfolio.scrollY";
const HEALTH_CHIPS: Array<{ key: PortfolioHealthLabel | "open"; label: string }> = [
  { key: "open", label: "Open" },
  { key: "blocked", label: "Blocked" },
  { key: "at_risk", label: "At risk" },
  { key: "on_track", label: "On track" },
  { key: "unknown", label: "Unknown" },
];

function toneClass(tone: HealthTone): string {
  switch (tone) {
    case "danger":
      return "pf-health-danger";
    case "warn":
      return "pf-health-warn";
    case "ok":
      return "pf-health-ok";
    case "muted":
      return "pf-health-muted";
    default: {
      const _x: never = tone;
      return _x;
    }
  }
}

function formatTargetDate(iso: string | null): string {
  if (!iso) return "No date";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function dependencyLabel(item: PortfolioRow["dependencies"]["waiting_on"][0]): string {
  if (item.restricted) return "Restricted dependency";
  const parts = [
    item.project_name,
    item.outcome_title,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Dependency";
}

function nextActionForRow(row: PortfolioRow): { label: string; href: string | null } {
  const decision = row.pending_decisions[0];
  if (decision) {
    return {
      label: "Review decision in Inbox",
      href: `/approvals?open=approvals:${decision.approval_id}`,
    };
  }
  const health = row.health.label;
  if (health === "blocked" && row.dependencies.waiting_on[0]) {
    const dep = row.dependencies.waiting_on[0];
    if (!dep.restricted && dep.task_id) {
      return {
        label: "View dependency in Work",
        href: `/tasks?open=tasks:${dep.task_id}`,
      };
    }
    return { label: "View dependency", href: null };
  }
  if (row.health.record_ref && typeof row.health.record_ref.task_id === "string") {
    return {
      label: "View next step",
      href: `/tasks?open=tasks:${row.health.record_ref.task_id}`,
    };
  }
  return { label: "Open project", href: null };
}

export function PortfolioBoard({
  viewToggle,
}: {
  userId: string;
  viewToggle?: ReactNode;
}) {
  const drawer = useEntityDrawerOptional();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const legacyOpenHandled = useRef(false);
  const scrollRestored = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);

  const [payload, setPayload] = useState<PortfolioListPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState(() => searchParams.get("q") ?? "");
  const [q, setQ] = useState(() => (searchParams.get("q") ?? "").trim());

  const healthFilter = searchParams.get("health") as PortfolioHealthLabel | null;
  const includeClosed = searchParams.get("include_closed") === "1";

  const relFilter = useRelFilter("projects");

  useEffect(() => {
    const t = window.setTimeout(() => setQ(searchInput.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const syncUrl = useCallback(
    (patch: Record<string, string | null>) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set("view", "portfolio");
      for (const [k, v] of Object.entries(patch)) {
        if (v == null || v === "") params.delete(k);
        else params.set(k, v);
      }
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  useEffect(() => {
    const current = (searchParams.get("q") ?? "").trim();
    if (current !== q) syncUrl({ q: q || null });
  }, [q, searchParams, syncUrl]);

  const buildQuery = useCallback(
    (cursor: string | null) => {
      const params = new URLSearchParams();
      if (healthFilter) params.set("health", healthFilter);
      if (includeClosed) params.set("include_closed", "1");
      if (q) params.set("q", q);
      if (cursor) params.set("cursor", cursor);
      const qs = params.toString();
      return qs
        ? `/cockpit/api/projects/portfolio?${qs}`
        : "/cockpit/api/projects/portfolio";
    },
    [healthFilter, includeClosed, q],
  );

  const loadPage = useCallback(
    async (cursor: string | null, append: boolean) => {
      if (append) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await apiGet<PortfolioListPayload>(buildQuery(cursor));
        setPayload((prev) => {
          if (append && prev) {
            return {
              ...res,
              rows: [...prev.rows, ...res.rows],
            };
          }
          return res;
        });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        if (!append) setPayload(null);
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [buildQuery],
  );

  useEffect(() => {
    // Same fetch-on-mount pattern as ProjectsBoard.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loadPage updates read-model state
    void loadPage(null, false);
  }, [loadPage]);

  useEffect(() => {
    const onFocus = () => void loadPage(null, false);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [loadPage]);

  useEffect(() => {
    if (legacyOpenHandled.current) return;
    const id = legacyBareOpenId(window.location.search);
    if (id && drawer) {
      legacyOpenHandled.current = true;
      drawer.openEntity("projects", id);
    }
  }, [drawer]);

  useEffect(() => {
    if (scrollRestored.current || loading) return;
    scrollRestored.current = true;
    try {
      const y = Number.parseInt(sessionStorage.getItem(SCROLL_STORAGE_KEY) ?? "", 10);
      if (Number.isFinite(y) && listRef.current) {
        listRef.current.scrollTop = y;
      }
    } catch {
      /* ignore */
    }
  }, [loading]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const onScroll = () => {
      try {
        sessionStorage.setItem(SCROLL_STORAGE_KEY, String(el.scrollTop));
      } catch {
        /* ignore */
      }
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  const totals: PortfolioTotals = payload?.totals ?? {
    open: 0,
    blocked: 0,
    at_risk: 0,
    on_track: 0,
    unknown: 0,
  };

  const rows = payload?.rows ?? [];
  const nextCursor = payload?.next_cursor ?? null;

  const selectHealthChip = (key: PortfolioHealthLabel | "open") => {
    if (key === "open") {
      syncUrl({ health: null });
      return;
    }
    syncUrl({ health: key });
  };

  function chipCount(key: PortfolioHealthLabel | "open"): number {
    if (key === "open") return totals.open;
    return totals[key];
  }

  const openProject = (id: string) => {
    drawer?.openEntity("projects", id);
  };

  return (
    <div className="tb-wrap pf-board">
      <div className="tb-header">
        <div className="tb-title">
          <h1>Projects</h1>
          <p>
            Portfolio view — which commitments are at risk, what is holding them
            up, and who can act next.
          </p>
        </div>
        <div className="tb-spacer" />
        {viewToggle}
        <div className="tb-filters">
          <label className="mirror-search">
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search projects…"
              aria-label="Search portfolio"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <label className="pf-filter-check">
            <input
              type="checkbox"
              checked={includeClosed}
              onChange={(e) =>
                syncUrl({ include_closed: e.target.checked ? "1" : null })
              }
            />
            Include closed
          </label>
        </div>
      </div>

      <RelFilterBanner state={relFilter} shown={rows.length} noun="Projects" />

      <div className="pf-totals" role="toolbar" aria-label="Portfolio totals">
        {HEALTH_CHIPS.map(({ key, label }) => {
          const active =
            key === "open" ? !healthFilter : healthFilter === key;
          return (
            <button
              key={key}
              type="button"
              className={active ? "pf-total-chip active" : "pf-total-chip"}
              onClick={() => selectHealthChip(key)}
            >
              <span className="pf-total-count">{chipCount(key)}</span>
              <span className="pf-total-label">{label}</span>
            </button>
          );
        })}
      </div>

      {error ? (
        <p className="mirror-error" role="alert">
          {error}
        </p>
      ) : null}

      {loading && !payload ? (
        <p className="mirror-muted">Loading portfolio…</p>
      ) : null}

      {!loading && !error && rows.length === 0 ? (
        <p className="mirror-muted">No projects match these filters.</p>
      ) : null}

      <div className="pf-rows" ref={listRef}>
        {rows.map((row) => (
          <PortfolioRowCard
            key={row.project.id}
            row={row}
            onOpen={() => openProject(row.project.id)}
          />
        ))}
      </div>

      {nextCursor ? (
        <PfLoadMore
          loading={loadingMore}
          onClick={() => void loadPage(nextCursor, true)}
        />
      ) : null}
    </div>
  );
}

function PfLoadMore({
  loading,
  onClick,
}: {
  loading: boolean;
  onClick: () => void;
}) {
  return (
    <div className="pf-load-more">
      <button type="button" disabled={loading} onClick={onClick}>
        {loading ? "Loading…" : "Load more"}
      </button>
    </div>
  );
}

function PortfolioRowCard({
  row,
  onOpen,
}: {
  row: PortfolioRow;
  onOpen: () => void;
}) {
  const tone = healthTone(row.health.label);
  const action = nextActionForRow(row);
  const deliverables = row.deliverables;
  const outcome = row.next_outcome;

  return (
    <article
      className="pf-row row-clickable"
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      role="button"
      tabIndex={0}
    >
      <div className="pf-row-main">
        <div className="pf-row-title">
          <strong>{row.project.name}</strong>
          {row.lead_desk ? (
            <span className="pf-lead">{row.lead_desk.name}</span>
          ) : null}
          {row.client ? (
            <span className="pf-client">{row.client.name}</span>
          ) : null}
        </div>
        <div className="pf-commitment">
          <span>{outcome?.title ?? "No commitment"}</span>
          <span className="pf-date">{formatTargetDate(outcome?.target_date ?? null)}</span>
          <span className="pf-deliverables">
            {deliverables.accepted}/{deliverables.required} accepted
          </span>
        </div>
      </div>
      <div className="pf-row-health">
        <span className={`pf-health ${toneClass(tone)}`}>
          {formatHealthSummary(row.health)}
        </span>
        {action.href ? (
          <Link
            href={action.href}
            className="pf-next-action"
            onClick={(e) => e.stopPropagation()}
          >
            {action.label}
          </Link>
        ) : (
          <span className="pf-next-action pf-next-action-muted">{action.label}</span>
        )}
      </div>
      {row.dependencies.waiting_on.length > 0 ? (
        <div className="pf-deps">
          <span className="pf-deps-label">Waiting on</span>
          {row.dependencies.waiting_on.slice(0, 3).map((dep, i) => (
            <span key={`w-${i}`} className="pf-dep-item">
              {dependencyLabel(dep)}
            </span>
          ))}
        </div>
      ) : null}
      {row.pending_decisions.length > 0 ? (
        <div className="pf-decisions">
          {row.pending_decisions.length} pending decision
          {row.pending_decisions.length === 1 ? "" : "s"}
        </div>
      ) : null}
      {row.top_risk ? (
        <div className="pf-risk">
          Escalation
          {row.top_risk.age ? ` · ${row.top_risk.age}` : ""}
          {row.top_risk.resumed ? " · resumed" : ""}
        </div>
      ) : null}
      {row.routes_missing.length > 0 ? (
        <div className="pf-routes-missing">
          Routes missing: {row.routes_missing.join(", ")}
        </div>
      ) : null}
    </article>
  );
}