"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AGENT_RUNTIME_OPTIONS } from "@/lib/cbmain";
import { apiGet } from "@/lib/api/client";
import type { CsuiteTalliesPayload } from "@/lib/cockpitCsuiteTallies";
import {
  emptyRuntimeHeatmap,
  emptyRuntimeHeatmapDrilldown,
  type HeatmapBucket,
  type HeatmapDrilldownPayload,
  type RuntimeHeatmapPayload,
} from "@/lib/cockpitRuntimeHeatmap";

// Day dropped (T#######, the operator) — only Month (default) and Year remain.
const BUCKETS: Array<{ key: HeatmapBucket; label: string }> = [
  { key: "month", label: "Month" },
  { key: "year", label: "Year" },
];

const PROVIDER_LABEL: Record<string, string> = {
  claude: "Claude",
  cursor: "Cursor",
  grok: "Grok",
  other: "Other",
  human: "Human / unassigned",
};

const HUMAN_TYPE_KEY = "human";
const HUMAN_TYPE_LABEL = "Human / unassigned";
const OTHER_TYPE_KEY = "other";
const OTHER_TYPE_LABEL = "Other";

function providerForType(type: string): string {
  if (type.startsWith("cursor")) return "cursor";
  if (type.startsWith("claude")) return "claude";
  if (type.startsWith("grok")) return "grok";
  return OTHER_TYPE_KEY;
}

function formatBucketLabel(bucket: HeatmapBucket, iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  if (bucket === "year") return String(d.getUTCFullYear());
  return d.toLocaleDateString("en-US", {
    month: "short",
    year: "2-digit",
    timeZone: "UTC",
  });
}

/** One row per runtime TYPE — the same list the Create-runtime form draws its
 * <select> from, plus a trailing "Human / unassigned" row (T#######). Totals
 * only (T#######, the operator: "I just want totals by group runtime type, I don't
 * need the details") — no nested per-runtime child rows. Every known
 * type renders, with zeros when unused (T#######). */
type TypeRow = {
  typeKey: string;
  label: string;
  /** Any row's provider for this type — same dot color for every runtime of
   * one type, so the first one seen is representative. */
  provider: string;
  totalsByBucket: Map<string, number>;
  total: number;
};

/** Sequential intensity scale (dataviz skill: quantitative gradient, not
 * categorical) — zero cells fall back to the empty track color so an
 * un-worked cell reads as "nothing happened" rather than "unknown". */
function cellBackground(value: number, max: number): string {
  if (!value) return "var(--bg2)";
  const ratio = max > 0 ? Math.min(value / max, 1) : 0;
  const alpha = 0.18 + ratio * 0.72;
  return `color-mix(in srgb, var(--accent) ${Math.round(alpha * 100)}%, transparent)`;
}

/**
 * Runtime task-completion heatmap (T#######; totals-by-type v3: T#######):
 * which agent runtimes (Claude, Cursor, Grok bots) we use most, and for
 * which C-suite role, month/year. One row per runtime TYPE (the same list
 * the Create-runtime form uses) plus a trailing "Human / unassigned" row —
 * totals only, no per-runtime breakdown. Sits next to CsuiteTalliesPanel on
 * /dash. No chart library in this app — same hand-rolled-CSS convention as
 * the stacked bar / funnel above; here a plain table so runtime names and
 * bucket dates stay screen-reader legible.
 */
export function RuntimeHeatmapPanel() {
  const [bucket, setBucket] = useState<HeatmapBucket>("month");
  const [roleId, setRoleId] = useState<string>("");
  const [roles, setRoles] = useState<CsuiteTalliesPayload["roles"]>([]);
  const [data, setData] = useState<RuntimeHeatmapPayload>(() =>
    emptyRuntimeHeatmap("month"),
  );
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [selected, setSelected] = useState<{
    typeKey: string;
    label: string;
    bucketStart: string;
  } | null>(null);
  const [drill, setDrill] = useState<HeatmapDrilldownPayload | null>(null);
  const [drillLoading, setDrillLoading] = useState(false);
  const [drillError, setDrillError] = useState<string | null>(null);

  // Role filter options: reuse the same live role-desk discovery the C-suite
  // tallies panel already fetches — no second role-listing RPC to keep in
  // sync with _csuite_role_subtree's notion of "a role". This is the "All /
  // CoS / CRO / COO / CPO / CCO" tab row — discovered live from the org
  // tree rather than hardcoded, same discipline as CsuiteTalliesPanel.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiGet<{ ok: boolean; data: CsuiteTalliesPayload }>(
          "/cockpit/api/csuite-tallies",
        );
        if (!cancelled) setRoles(res.data?.roles ?? []);
      } catch {
        // The role filter is additive; a failure here shouldn't block the grid.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ bucket });
      if (roleId) qs.set("role_id", roleId);
      const res = await apiGet<{ ok: boolean; data: RuntimeHeatmapPayload }>(
        `/cockpit/api/runtime-heatmap?${qs.toString()}`,
      );
      setData(res.data ?? emptyRuntimeHeatmap(bucket));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [bucket, roleId]);

  useEffect(() => {
    void load();
  }, [load]);

  // The grid underneath a drill-down can change (bucket/role); drop the
  // stale selection rather than show a list that no longer matches a visible
  // cell. The drill-down always re-derives from the current bucket/roleId,
  // so it already respects whichever role tab is selected.
  useEffect(() => {
    setSelected(null);
    setDrill(null);
    setDrillError(null);
  }, [bucket, roleId]);

  const bucketCols = useMemo(() => {
    // Newest → oldest (current period leftmost), and drop any bucket with no
    // completed tasks (T#######, the operator).
    const totals = new Map<string, number>();
    for (const r of data.rows) {
      totals.set(r.bucket_start, (totals.get(r.bucket_start) ?? 0) + r.completed);
    }
    return Array.from(totals.entries())
      .filter(([, n]) => n > 0)
      .map(([b]) => b)
      .sort()
      .reverse();
  }, [data.rows]);

  // Group every (runtime, bucket) cell straight into (runtime TYPE, bucket)
  // totals — no intermediate per-runtime rows are kept for rendering. Types
  // with no data are still emitted as all-zero rows.
  const typeRows = useMemo<TypeRow[]>(() => {
    const byType = new Map<
      string,
      { provider: string; totalsByBucket: Map<string, number> }
    >();
    for (const r of data.rows) {
      const key = r.runtime || OTHER_TYPE_KEY;
      let entry = byType.get(key);
      if (!entry) {
        entry = { provider: r.provider, totalsByBucket: new Map() };
        byType.set(key, entry);
      }
      entry.totalsByBucket.set(
        r.bucket_start,
        (entry.totalsByBucket.get(r.bucket_start) ?? 0) + r.completed,
      );
    }

    const rows: TypeRow[] = [];
    for (const opt of AGENT_RUNTIME_OPTIONS) {
      // Every known type always renders (zeros when unused) so the table
      // shape is stable (T#######).
      const entry =
        byType.get(opt.value) ?? {
          provider: providerForType(opt.value),
          totalsByBucket: new Map<string, number>(),
        };
      byType.delete(opt.value);
      const total = Array.from(entry.totalsByBucket.values()).reduce(
        (sum, v) => sum + v,
        0,
      );
      rows.push({
        typeKey: opt.value,
        label: opt.label,
        provider: entry.provider,
        totalsByBucket: entry.totalsByBucket,
        total,
      });
    }

    const humanEntry = byType.get(HUMAN_TYPE_KEY);
    byType.delete(HUMAN_TYPE_KEY);

    // Any type not in the known list (a new CHECK value this UI hasn't been
    // taught yet) folds into a visible "Other" row rather than vanishing.
    if (byType.size) {
      const otherTotalsByBucket = new Map<string, number>();
      let otherProvider = OTHER_TYPE_KEY;
      for (const entry of byType.values()) {
        otherProvider = entry.provider;
        for (const [b, v] of entry.totalsByBucket) {
          otherTotalsByBucket.set(b, (otherTotalsByBucket.get(b) ?? 0) + v);
        }
      }
      const total = Array.from(otherTotalsByBucket.values()).reduce(
        (sum, v) => sum + v,
        0,
      );
      rows.push({
        typeKey: OTHER_TYPE_KEY,
        label: OTHER_TYPE_LABEL,
        provider: otherProvider,
        totalsByBucket: otherTotalsByBucket,
        total,
      });
    }

    const humanTotals = humanEntry?.totalsByBucket ?? new Map<string, number>();
    rows.push({
      typeKey: HUMAN_TYPE_KEY,
      label: HUMAN_TYPE_LABEL,
      provider: "human",
      totalsByBucket: humanTotals,
      total: Array.from(humanTotals.values()).reduce((sum, v) => sum + v, 0),
    });

    return rows;
  }, [data.rows]);

  const maxValue = useMemo(
    () =>
      Math.max(
        1,
        ...typeRows.flatMap((row) => Array.from(row.totalsByBucket.values())),
      ),
    [typeRows],
  );

  const onCellClick = useCallback(
    async (row: TypeRow, bucketStart: string) => {
      setSelected({ typeKey: row.typeKey, label: row.label, bucketStart });
      setDrillLoading(true);
      setDrillError(null);
      try {
        const qs = new URLSearchParams({
          bucket,
          bucket_start: bucketStart,
          runtime_type: row.typeKey,
        });
        if (roleId) qs.set("role_id", roleId);
        const res = await apiGet<{ ok: boolean; data: HeatmapDrilldownPayload }>(
          `/cockpit/api/runtime-heatmap/drilldown?${qs.toString()}`,
        );
        setDrill(
          res.data ?? emptyRuntimeHeatmapDrilldown(bucket, bucketStart, row.typeKey),
        );
      } catch (e) {
        setDrillError(e instanceof Error ? e.message : String(e));
      } finally {
        setDrillLoading(false);
      }
    },
    [bucket, roleId],
  );

  const totalCompleted = useMemo(
    () => data.rows.reduce((sum, r) => sum + r.completed, 0),
    [data.rows],
  );

  return (
    <section className="dash-band" aria-label="Agent runtime usage heatmap">
      <div className="dash-band-head">
        <h2>Agent runtime usage</h2>
      </div>

      <div className="rt-heatmap-controls">
        <div className="status-filter" role="group" aria-label="Time bucket">
          {BUCKETS.map((b) => (
            <button
              key={b.key}
              type="button"
              className={bucket === b.key ? "active" : undefined}
              aria-pressed={bucket === b.key}
              onClick={() => setBucket(b.key)}
            >
              {b.label}
            </button>
          ))}
        </div>
        {roles.length ? (
          <div className="status-filter" role="group" aria-label="C-suite role">
            <button
              type="button"
              className={roleId === "" ? "active" : undefined}
              aria-pressed={roleId === ""}
              onClick={() => setRoleId("")}
            >
              All
            </button>
            {roles
              .filter((r) => r.desk_project_id)
              .map((r) => (
                <button
                  key={r.key}
                  type="button"
                  className={roleId === r.desk_project_id ? "active" : undefined}
                  aria-pressed={roleId === r.desk_project_id}
                  onClick={() => setRoleId(r.desk_project_id as string)}
                >
                  {r.label}
                </button>
              ))}
          </div>
        ) : null}
      </div>

      <p className="muted dash-empty" style={{ margin: "0.5rem 0 0.75rem" }}>
        Completed tasks (status=done, excluding cancelled/archived) per agent
        runtime type{data.timezone ? `, bucketed in ${data.timezone}` : ""}.
        Click a cell to see its tasks.
        {loading ? " · loading…" : null}
        {!loading && !error ? ` · ${totalCompleted} total in view` : null}
      </p>

      {error ? (
        <div className="error" style={{ marginBottom: "1rem" }}>
          {error}
        </div>
      ) : null}

      {!loading && !error && !bucketCols.length ? (
        <p className="muted dash-empty">No completed tasks in this window.</p>
      ) : !error ? (
        <div className="rt-heatmap-scroll">
          <table className="rt-heatmap-table">
            <thead>
              <tr>
                <th scope="col" className="rt-heatmap-corner">
                  Runtime
                </th>
                {bucketCols.map((b) => (
                  <th key={b} scope="col" title={b}>
                    {formatBucketLabel(bucket, b)}
                  </th>
                ))}
                <th scope="col">Total</th>
              </tr>
            </thead>
            <tbody>
              {typeRows.map((row) => (
                <tr key={row.typeKey}>
                  <th scope="row" className="rt-heatmap-rowhead">
                    <span
                      className="rt-heatmap-provider-dot"
                      data-provider={row.provider}
                      aria-hidden="true"
                      title={PROVIDER_LABEL[row.provider] ?? row.provider}
                    />
                    {row.label}
                  </th>
                  {bucketCols.map((b) => {
                    const v = row.totalsByBucket.get(b) ?? 0;
                    const isSelected =
                      selected?.bucketStart === b && selected?.typeKey === row.typeKey;
                    return (
                      <td key={b}>
                        <button
                          type="button"
                          className={`rt-heatmap-cell${isSelected ? " selected" : ""}`}
                          style={{ background: cellBackground(v, maxValue) }}
                          onClick={() => void onCellClick(row, b)}
                          aria-label={`${row.label}, ${formatBucketLabel(bucket, b)}: ${v} completed task${v === 1 ? "" : "s"}`}
                          title={String(v)}
                        >
                          {v > 0 ? v : ""}
                        </button>
                      </td>
                    );
                  })}
                  <td className="rt-heatmap-total">{row.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {selected ? (
        <div className="rt-heatmap-drill" aria-label="Selected cell tasks">
          <h3>
            {selected.label} — {formatBucketLabel(bucket, selected.bucketStart)}
          </h3>
          {drillLoading ? (
            <p className="muted dash-empty">Loading…</p>
          ) : drillError ? (
            <div className="error">{drillError}</div>
          ) : !drill || !drill.rows.length ? (
            <p className="muted dash-empty">No completed tasks in this cell.</p>
          ) : (
            <p className="dash-empty">
              {drill.rows.length} completed task{drill.rows.length === 1 ? "" : "s"} in this cell.{" "}
              <Link href="/tasks?status=done">Open filtered tasks →</Link>
            </p>
          )}
        </div>
      ) : null}
    </section>
  );
}
