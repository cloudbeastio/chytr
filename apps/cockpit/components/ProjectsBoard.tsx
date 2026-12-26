"use client";

import { DomainChip } from "@/components/DomainChip";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { DomainFilter } from "@/components/DomainFilter";
import { useTaskFirst } from "@/components/TaskFirstProvider";
import {
  deskPageHref,
  deskPageLinkAllowed,
} from "@/lib/desk/deskViews";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { legacyBareOpenId } from "@/lib/deepLink";
import { EntityCreateModal } from "@/components/entity/EntityCreateModal";
import { ProjectStatusFilter } from "@/components/ProjectStatusFilter";
import { ProjectTypeFilter } from "@/components/ProjectTypeFilter";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { apiGet, apiSend } from "@/lib/api/client";
import type { Domain } from "@/lib/domain";
import { filterByDbDomain, normDbDomain } from "@/lib/domain";
import { useDomains } from "@/components/DomainsProvider";
import {
  PROJECT_STATUS_LABELS,
  PROJECT_STATUS_VALUES,
  PROJECT_TYPE_LABELS,
  type ProjectListItem,
  type ProjectStatus,
  type ProjectStatusFilterValue,
  type ProjectType,
  type ProjectTypeFilterValue,
} from "@/lib/projects";

type BoardRow = ProjectListItem & {
  domain?: string | null;
  deal_name?: string | null;
  campaign_name?: string | null;
};

const SEARCH_DEBOUNCE_MS = 250;

function normalizeStatus(raw: string | null | undefined): ProjectStatus | null {
  const s = (raw || "").toLowerCase();
  if ((PROJECT_STATUS_VALUES as readonly string[]).includes(s)) {
    return s as ProjectStatus;
  }
  return null;
}

function itemDomain(p: BoardRow): string | null {
  return p.domain ?? null;
}

export function ProjectsBoard({
  userId: _userId,
  viewToggle,
  title = "Projects",
}: {
  userId: string;
  /** Team ↔ List switch rendered by the Desks workspace. */
  viewToggle?: ReactNode;
  title?: string;
}) {
  const drawer = useEntityDrawerOptional();
  const taskFirst = useTaskFirst();
  const legacyOpenHandled = useRef(false);
  const { domainColor } = useDomains();
  const [projects, setProjects] = useState<BoardRow[]>([]);
  const [total, setTotal] = useState(0);
  const [hiddenInactive, setHiddenInactive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [domain, setDomain] = useState<"all" | Domain>("all");
  // Default Active — the operator, 2026-08-11: see only live work first.
  const [status, setStatus] = useState<ProjectStatusFilterValue>("active");
  const [projectType, setProjectType] =
    useState<ProjectTypeFilterValue>("all");
  const [createOpen, setCreateOpen] = useState(false);
  const [movingId, setMovingId] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [q, setQ] = useState("");

  useEffect(() => {
    const t = window.setTimeout(() => {
      setQ(searchInput.trim());
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  // T####### §4.2 — a RelatedPanel "View all" lands here with ?rel=<host>:<id>:<edge>.
  const relFilter = useRelFilter("projects");
  const { filterRows: relFilterRows, active: relActive } = relFilter;

  const load = useCallback(async () => {
    setError(null);
    try {
      const params = new URLSearchParams();
      // Cancelled rows are hidden by the route unless include_inactive=1.
      // All / Cancelled need them; every other chip does not — but a related
      // set may contain them, and the user asked for that set.
      if (status === "all" || status === "cancelled" || relActive) {
        params.set("include_inactive", "1");
      }
      if (projectType !== "all") params.set("project_type", projectType);
      if (q) params.set("q", q);
      const qs = params.toString();
      const url = qs
        ? `/cockpit/api/projects?${qs}`
        : "/cockpit/api/projects";
      const res = await apiGet<{
        projects: BoardRow[];
        total?: number;
        hidden_inactive?: number;
      }>(url);
      setProjects(res.projects || []);
      setTotal(typeof res.total === "number" ? res.total : (res.projects || []).length);
      setHiddenInactive(
        typeof res.hidden_inactive === "number" ? res.hidden_inactive : 0,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [status, projectType, q, relActive]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    // Bare legacy ids only, once on mount: re-running on every `drawer`
    // change re-opened `?open=tasks:<id>` as a project (T#######).
    if (legacyOpenHandled.current) return;
    const id = legacyBareOpenId(window.location.search);
    if (id && drawer) {
      legacyOpenHandled.current = true;
      drawer.openEntity("projects", id);
    }
  }, [drawer]);

  useEffect(() => {
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load]);

  const filtered = useMemo(() => {
    const withDom = relFilterRows(projects, (p) => p.id).map((p) => ({
      ...p,
      domain: itemDomain(p),
    }));
    let list = filterByDbDomain(withDom, domain);
    // The default Active chip would hide related projects in any other
    // status, so it stands down while a related set is being shown.
    if (status !== "all" && !relActive) {
      list = list.filter(
        (p) => (p.status || "").toLowerCase() === status,
      );
    }
    return list;
  }, [projects, domain, status, relActive, relFilterRows]);

  function openProject(id: string) {
    drawer?.openEntity("projects", id);
  }

  async function moveStatus(project: BoardRow, next: string) {
    if (!next || next === (project.status || "").toLowerCase()) return;
    if (!(PROJECT_STATUS_VALUES as readonly string[]).includes(next)) return;
    setMovingId(project.id);
    setError(null);
    setProjects((prev) =>
      prev.map((p) => (p.id === project.id ? { ...p, status: next } : p)),
    );
    try {
      await apiSend(`/cockpit/api/projects/${project.id}`, "PATCH", {
        status: next,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      void load();
    } finally {
      setMovingId(null);
    }
  }

  const shownCount = filtered.length;
  const searching = Boolean(q);

  return (
    <div className="tb-wrap">
      <div className="tb-header">
        <div className="tb-title">
          <h1>{title}</h1>
          <p>
            Table of projects. Click a row to open the project drawer;
            change status inline.
          </p>
          <p className="mirror-count">
            {searching
              ? `${shownCount} match${shownCount === 1 ? "" : "es"} for “${q}”`
              : `Showing ${shownCount} of ${total}`}
            {domain !== "all" ? " — narrowed by domain" : ""}
            {status !== "all" ? ` — ${PROJECT_STATUS_LABELS[status]}` : ""}
            {hiddenInactive > 0 && status !== "all" && status !== "cancelled"
              ? ` — ${hiddenInactive} cancelled/archived hidden`
              : ""}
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
              aria-label="Search projects"
              autoComplete="off"
              spellCheck={false}
            />
            {searchInput ? (
              <button
                type="button"
                className="mirror-search-clear"
                onClick={() => {
                  setSearchInput("");
                  setQ("");
                }}
                aria-label="Clear search"
              >
                ×
              </button>
            ) : null}
          </label>
          <div className="tb-fld tb-dom">
            <label>Domain</label>
            <DomainFilter value={domain} onChange={setDomain} />
          </div>
          <div className="tb-fld">
            <label>Status</label>
            <ProjectStatusFilter value={status} onChange={setStatus} />
          </div>
          <div className="tb-fld">
            <label>Type</label>
            <ProjectTypeFilter value={projectType} onChange={setProjectType} />
          </div>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setCreateOpen(true)}
        >
          + New project
        </button>
      </div>

      {error ? <div className="error">{error}</div> : null}

      <RelFilterBanner state={relFilter} shown={shownCount} noun="Projects" />

      {filtered.length === 0 ? (
        <div className="empty">
          {searching
            ? `No projects match “${q}”.`
            : "No projects in this filter."}
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Status</th>
                <th>Type</th>
                <th>Classification</th>
                <th>Account</th>
                <th>Pulse</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((p) => {
                const label = p.name || p.slug || p.id;
                const d = normDbDomain(p.domain);
                return (
                  <tr
                    key={p.id}
                    className="row-clickable"
                    style={{ opacity: movingId === p.id ? 0.55 : 1 }}
                    onClick={() => openProject(p.id)}
                  >
                    <td>
                      {taskFirst && deskPageLinkAllowed(p.project_type ?? null) ? (
                        <Link
                          href={deskPageHref(p.id)}
                          className="tb-tname"
                          style={{
                            borderLeft: `3px solid ${domainColor(p.domain)}`,
                            paddingLeft: 8,
                            display: "inline-block",
                          }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          {label}
                        </Link>
                      ) : (
                        <button
                          type="button"
                          className="tb-tname"
                          style={{
                            borderLeft: `3px solid ${domainColor(p.domain)}`,
                            paddingLeft: 8,
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            openProject(p.id);
                          }}
                        >
                          {label}
                        </button>
                      )}
                      {d ? (
                        <span style={{ marginLeft: 8 }}><DomainChip code={d} /></span>
                      ) : null}
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <select
                        aria-label={`Status for ${label}`}
                        value={(p.status || "").toLowerCase()}
                        disabled={movingId === p.id}
                        onChange={(e) => void moveStatus(p, e.target.value)}
                      >
                        {!normalizeStatus(p.status) ? (
                          <option value={p.status || ""} disabled>
                            {p.status || "—"}
                          </option>
                        ) : null}
                        {PROJECT_STATUS_VALUES.map((s) => (
                          <option key={s} value={s}>
                            {PROJECT_STATUS_LABELS[s]}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      {p.project_type
                        ? PROJECT_TYPE_LABELS[p.project_type as ProjectType] ||
                          p.project_type
                        : "—"}
                    </td>
                    <td>{p.classification || "—"}</td>
                    <td>
                      {p.account_id ? (
                        <button
                          type="button"
                          className="tb-tname"
                          onClick={(e) => {
                            e.stopPropagation();
                            drawer?.openEntity("accounts", p.account_id!);
                          }}
                        >
                          {p.account_name || "account"}
                        </button>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>
                      {p.pulse ? (
                        <span
                          className="project-pulse-board"
                          title={`Live ${p.pulse.live_work_items} · Stuck ${p.pulse.stuck_tasks} · Next ${p.pulse.next_tasks}`}
                        >
                          L{p.pulse.live_work_items} · S{p.pulse.stuck_tasks}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>
                      {p.updated_at
                        ? new Date(p.updated_at).toLocaleDateString()
                        : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {createOpen ? (
        <EntityCreateModal
          table="projects"
          open
          onClose={() => setCreateOpen(false)}
          onCreated={() => {
            setCreateOpen(false);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}
