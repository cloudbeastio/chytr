"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { WorkItemsList } from "@/components/WorkItemsList";
import { apiGet } from "@/lib/api/client";
import type { WorkItem } from "@/lib/workItems";

const STATUS_FILTERS = [
  "all",
  "running",
  "claimed",
  "pending",
  "done",
  "failed",
  "timed_out",
  "skipped",
  "blocked",
] as const;

export function WorkItemsBoard() {
  const [items, setItems] = useState<WorkItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<(typeof STATUS_FILTERS)[number]>("all");
  // Deep-link target from ?item=<id> (e.g. the Pending PRs session chip links here).
  const [highlightId, setHighlightId] = useState<string | null>(null);
  // Dashboard deep-link ?project=<project_id> — desk of the bound task.
  const [projectFilter, setProjectFilter] = useState<string | null>(null);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiGet<{ items: WorkItem[] }>("/cockpit/api/work-items");
      setItems(res.items || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Read the deep-link target once on mount (client-only; avoids useSearchParams
  // Suspense bailout). Force filter to "all" so the target is never filtered out.
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const proj = sp.get("project");
    if (proj) setProjectFilter(proj);
    const id = sp.get("item");
    if (id) {
      setHighlightId(id);
      setFilter("all");
    }
  }, []);

  // When items arrive and a deep-link target is set, scroll it into view.
  useEffect(() => {
    if (!highlightId || items.length === 0) return;
    if (!items.some((i) => i.id === highlightId)) return;
    const el = document.getElementById(`wi-${highlightId}`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [highlightId, items]);

  // T####### §4.2 — a RelatedPanel "View all" lands here with ?rel=<host>:<id>:<edge>.
  const relFilter = useRelFilter("work_items");
  const { filterRows: relFilterRows } = relFilter;

  const shown = useMemo(() => {
    const related = relFilterRows(items, (i) => i.id);
    const byProject = projectFilter
      ? related.filter((i) => i.project_id === projectFilter)
      : related;
    return filter === "all" ? byProject : byProject.filter((i) => i.status === filter);
  }, [items, filter, projectFilter, relFilterRows]);

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Work Items</h1>
          <p>
            Agent work-item ledger — every claimed unit, its session,
            branches, and outcome. In-flight rows (pending / claimed /
            running) also appear on <Link href="/queue">Queues</Link>.
          </p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => void load()}
        >
          {busy ? "Loading…" : "Refresh"}
        </button>
      </div>

      <div
        className="filter-row"
        style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}
      >
        {STATUS_FILTERS.map((s) => (
          <button
            key={s}
            type="button"
            className={`chip ${filter === s ? "chip-ok" : "chip-off"}`}
            onClick={() => setFilter(s)}
            style={{ cursor: "pointer", border: "none" }}
          >
            {s}
            {s === "all" ? ` (${items.length})` : ""}
          </button>
        ))}
      </div>

      {projectFilter ? (
        <div style={{ marginBottom: 12 }}>
          <button
            type="button"
            className="chip chip-ok"
            style={{ cursor: "pointer", border: "none" }}
            onClick={() => setProjectFilter(null)}
            title="Clear desk filter"
          >
            desk {projectFilter.slice(0, 8)} ✕
          </button>
        </div>
      ) : null}

      {error ? <div className="error">{error}</div> : null}

      <RelFilterBanner state={relFilter} shown={shown.length} noun="Work items" />

      {shown.length === 0 && busy ? (
        <div className="empty">Loading…</div>
      ) : (
        <WorkItemsList
          items={shown}
          highlightId={highlightId}
          emptyMessage={
            busy
              ? "Loading…"
              : "No work items. The ledger fills as agents clock in (work_clock_in)."
          }
        />
      )}
    </>
  );
}
