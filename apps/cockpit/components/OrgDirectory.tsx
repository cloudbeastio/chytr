"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { EntityRef } from "@/components/EntityRef";
import { apiGet } from "@/lib/api/client";
import {
  matchRuntimes,
  runtimeTypeLabel,
  sortRuntimes,
  type RuntimeLite,
} from "@/lib/agentDetail";
import {
  DIRECTORY_SECTIONS,
  REGISTRY_VERSION,
  matchEntries,
  visibleEntries,
  type CapabilityEntry,
} from "@/lib/capabilityRegistry";
import { IconChevronRight, IconPage } from "@/components/gooseIcons";
import type { OpsJobsData } from "@/lib/opsJobs";
import type { ProjectListItem } from "@/lib/projects";
import type { Skill } from "@/lib/skills";
import type { WorkflowTemplateListRow } from "@/lib/workflows";

/**
 * Organization directory (Goose slice 1, T#######): every registry destination,
 * grouped by DIRECTORY_SECTIONS, filterable as-you-type. `isAdmin` is the same
 * hide-only hint the nav uses (T#######); every route keeps its own guards when
 * visited.
 *
 * T####### (§2 last row, §6): this was a STATIC list of route links with no
 * record data at all — the one surface in Cockpit whose job is to say "here is
 * the organization" showed nothing of it. Each entry that has an existing list
 * endpoint now carries a live count plus the first few records as `EntityRef`s,
 * so `/org` opens records, not only pages. Entries with no suitable endpoint
 * stay link-only rather than being filled with invented data.
 *
 * The live rows are a LAYOUT change, so they ship behind the New UI toggle:
 * the flag-off renderer stays link-only and byte-identical (pinned by
 * goose-slice1, "today's directory unchanged when off").
 */

/** How many records preview under a directory row. */
const LIVE_PREVIEW = 5;

type LiveRow = { table: string; id: string; label: string };
type LiveGroup = { rows: LiveRow[]; total: number };
/** Keyed by `CapabilityEntry.key`. */
type LiveIndex = Record<string, LiveGroup>;

/** Desk-shaped `projects.project_type` values (design §1). Anything else —
 * `client`, or unset — is a client/delivery project, which is what `/projects`
 * lists. */
const DESK_TYPES = new Set(["root", "role", "team", "drone"]);

function group(rows: LiveRow[]): LiveGroup {
  return { rows: rows.slice(0, LIVE_PREVIEW), total: rows.length };
}

/**
 * Reads the EXISTING list endpoints — no new reader, no new route. Each source
 * degrades on its own: a failing or forbidden endpoint (routines and skills are
 * admin-gated in places) just leaves that entry link-only, exactly as it is
 * today.
 */
async function loadLive(): Promise<LiveIndex> {
  const out: LiveIndex = {};

  const [projects, routines, workflows, skills] = await Promise.allSettled([
    apiGet<{ projects?: ProjectListItem[] }>("/cockpit/api/projects"),
    apiGet<{ jobs?: OpsJobsData }>("/cockpit/api/ops/jobs"),
    apiGet<{ templates?: WorkflowTemplateListRow[] }>("/cockpit/api/workflows"),
    apiGet<{ skills?: Skill[] }>("/cockpit/api/skills"),
  ]);

  if (projects.status === "fulfilled") {
    const all = projects.value.projects ?? [];
    const toRow = (p: ProjectListItem): LiveRow => ({
      table: "projects",
      id: p.id,
      label: p.name || p.slug || p.id,
    });
    out.desks = group(
      all.filter((p) => DESK_TYPES.has(p.project_type || "")).map(toRow),
    );
    out.projects = group(
      all.filter((p) => !DESK_TYPES.has(p.project_type || "")).map(toRow),
    );
  }

  if (routines.status === "fulfilled") {
    // A routine's identity IS its name (`ops.routines.name`) — that is the id
    // `openEntity("ops_jobs", …)` takes.
    const planeA = routines.value.jobs?.plane_a ?? [];
    out.routines = group(
      planeA
        .filter((j) => j.name)
        .map((j) => ({ table: "ops_jobs", id: j.name, label: j.name })),
    );
  }

  if (workflows.status === "fulfilled") {
    out.workflows = group(
      (workflows.value.templates ?? []).map((t) => ({
        table: "workflows",
        id: t.id,
        label: t.name || t.slug || t.id,
      })),
    );
  }

  if (skills.status === "fulfilled") {
    out.knowledge = group(
      (skills.value.skills ?? []).map((s) => ({
        table: "skills",
        id: s.id,
        label: s.title || s.slug,
      })),
    );
  }

  return out;
}

/**
 * The live row under a directory entry: count + the first few records.
 *
 * Styled with the existing `muted small` / `chip` utilities rather than new
 * rules — `app/globals.css` is outside this change, and a semantic hook
 * (`org-live`) is left on the wrapper for a later pass to target.
 */
function LiveRecords({ live }: { live: LiveGroup | undefined }) {
  if (!live || live.total === 0) return null;
  return (
    <div className="org-live muted small" data-testid="org-live">
      <span className="chip chip-off org-live-count">{live.total}</span>{" "}
      {live.rows.map((r, i) => (
        <span key={`${r.table}:${r.id}`}>
          {i > 0 ? <span aria-hidden="true"> · </span> : null}
          <EntityRef table={r.table} id={r.id} label={r.label} noGlyph />
        </span>
      ))}
      {live.total > live.rows.length ? (
        <span className="org-live-more"> +{live.total - live.rows.length}</span>
      ) : null}
    </div>
  );
}
export function OrgDirectory({
  isAdmin,
  goose = false,
}: {
  isAdmin: boolean;
  /** T####### — feature.cockpit_four_destinations on: render the Goose look
   * (cards, section header rows, list rows). Off renders today's markup. */
  goose?: boolean;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim();
  const drawer = useEntityDrawerOptional();

  // Agents (T#######): every runtime, enabled first. Clicking one opens the
  // agent detail view in the entity drawer. Additive — a failed list just
  // leaves the section out.
  const [runtimes, setRuntimes] = useState<RuntimeLite[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const data = await apiGet<{ runtimes?: RuntimeLite[] }>(
          "/cockpit/api/runtimes?all=1",
        );
        if (!cancelled) setRuntimes([...(data.runtimes ?? [])].sort(sortRuntimes));
      } catch {
        if (!cancelled) setRuntimes([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  const agents = useMemo(
    () => (runtimes ? (q ? matchRuntimes(q, runtimes) : runtimes) : []),
    [runtimes, q],
  );
  const openAgent = (id: string) => drawer?.openEntity("agent_runtimes", id);

  // Live records per directory entry (T#######). Additive and best-effort:
  // a source that fails leaves its entry link-only, as before.
  const [live, setLive] = useState<LiveIndex>({});
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const data = await loadLive();
        if (!cancelled) setLive(data);
      } catch {
        if (!cancelled) setLive({});
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const liveIndex = useMemo<LiveIndex>(() => {
    if (!runtimes) return live;
    return {
      ...live,
      agents: {
        rows: runtimes.slice(0, LIVE_PREVIEW).map((r) => ({
          table: "agent_runtimes",
          id: r.id,
          label: r.name,
        })),
        total: runtimes.length,
      },
    };
  }, [live, runtimes]);

  const sections = useMemo(() => {
    const visible = visibleEntries(isAdmin);
    return DIRECTORY_SECTIONS.map((section) => ({
      section,
      entries: visible.filter((e) => e.section === section),
    })).filter((s) => s.entries.length > 0);
  }, [isAdmin]);

  const matches = useMemo(
    () => (q ? matchEntries(q, isAdmin) : []),
    [q, isAdmin],
  );

  const search = (
    <label className="mirror-search">
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search destinations…"
        aria-label="Search destinations"
        autoComplete="off"
        spellCheck={false}
      />
      {query ? (
        <button
          type="button"
          className="mirror-search-clear"
          onClick={() => setQuery("")}
          aria-label="Clear search"
        >
          ×
        </button>
      ) : null}
    </label>
  );

  if (goose) {
    const total = sections.reduce((n, s) => n + s.entries.length, 0);
    return (
      <div className="goose-org">
        <div className="goose-org-head">
          <div>
            <p className="goose-eyebrow">Directory</p>
            <h1 className="goose-title">Organization</h1>
            <p className="goose-sub">
              {total} destinations, searchable. Registry v{REGISTRY_VERSION}.
            </p>
          </div>
          {search}
        </div>

        {q ? (
          <section className="goose-card">
            <div className="goose-section-head">
              <h2>Matches</h2>
              <span className="goose-meta">{matches.length}</span>
            </div>
            {matches.length > 0 ? (
              <ul className="goose-list">
                {matches.map((entry) => (
                  <li key={entry.key}>
                    <GooseRow entry={entry} meta={entry.section} />
                    <LiveRecords live={liveIndex[entry.key]} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="goose-sub">No matching pages</p>
            )}
          </section>
        ) : (
          sections.map(({ section, entries }) => (
            <section key={section} className="goose-card">
              <div className="goose-section-head">
                <h2>{section}</h2>
                <span className="goose-meta">
                  {entries.length} {entries.length === 1 ? "page" : "pages"}
                </span>
              </div>
              <ul className="goose-list">
                {entries.map((entry) => (
                  <li key={entry.key}>
                    <GooseRow entry={entry} />
                    <LiveRecords live={liveIndex[entry.key]} />
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}

        {agents.length > 0 ? (
          <section className="goose-card" data-testid="org-agents">
            <div className="goose-section-head">
              <h2>Agents</h2>
              <span className="goose-meta">
                {agents.length} {agents.length === 1 ? "agent" : "agents"}
              </span>
            </div>
            <ul className="goose-list org-agents-list">
              {agents.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    className="goose-row goose-row-btn"
                    onClick={() => openAgent(r.id)}
                  >
                    <span className="goose-tile" aria-hidden>
                      🤖
                    </span>
                    <span className="goose-row-body">
                      <span className="goose-row-title">{r.name}</span>
                      <span className="goose-row-meta">
                        {runtimeTypeLabel(r.runtime)}
                        {r.enabled === false ? " · disabled" : ""}
                      </span>
                    </span>
                    <IconChevronRight className="goose-chevron" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    );
  }

  return (
    <div>
      <div className="panel-head">
        <div>
          <h1>Organization</h1>
          <p>Every Cockpit destination, searchable. Registry v{REGISTRY_VERSION}.</p>
        </div>
        <label className="mirror-search">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search destinations…"
            aria-label="Search destinations"
            autoComplete="off"
            spellCheck={false}
          />
          {query ? (
            <button
              type="button"
              className="mirror-search-clear"
              onClick={() => setQuery("")}
              aria-label="Clear search"
            >
              ×
            </button>
          ) : null}
        </label>
      </div>

      {q ? (
        matches.length > 0 ? (
          <div className="list">
            {matches.map((entry) => (
              <div key={entry.key} className="card">
                <h3>
                  <Link href={entry.route}>{entry.label}</Link>
                </h3>
                <div className="meta">
                  {entry.section}
                  {entry.aliases.length > 0
                    ? ` · ${entry.aliases.join(" · ")}`
                    : null}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="empty">No matches</p>
        )
      ) : (
        sections.map(({ section, entries }) => (
          <section key={section} className="settings-card">
            <h2>{section}</h2>
            <div className="settings-grid">
              {entries.map((entry) => (
                <DirectoryEntry key={entry.key} entry={entry} />
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}

function DirectoryEntry({ entry }: { entry: CapabilityEntry }) {
  return (
    <div>
      <Link href={entry.route}>{entry.label}</Link>
      {entry.aliases.length > 0 ? (
        <>
          <br />
          <small className="muted">{entry.aliases.join(" · ")}</small>
        </>
      ) : null}
    </div>
  );
}

function GooseRow({ entry, meta }: { entry: CapabilityEntry; meta?: string }) {
  const line =
    meta ??
    (entry.aliases.length > 0 ? entry.aliases.join(" · ") : entry.route);
  return (
    <Link href={entry.route} className="goose-row">
      <span className="goose-tile">
        <IconPage />
      </span>
      <span className="goose-row-body">
        <span className="goose-row-title">{entry.label}</span>
        <span className="goose-row-meta">{line}</span>
      </span>
      <IconChevronRight className="goose-chevron" />
    </Link>
  );
}
