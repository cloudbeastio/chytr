"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { StackedBarCard } from "@/components/charts/BarChartCard";
import { apiGet } from "@/lib/api/client";
import {
  emptyCsuiteTallies,
  type CsuiteTalliesPayload,
  type CsuiteTallyPeriod,
} from "@/lib/cockpitCsuiteTallies";

const PERIODS: Array<{ key: CsuiteTallyPeriod; label: string }> = [
  { key: "day", label: "Day" },
  { key: "week", label: "Week" },
  { key: "month", label: "Month" },
];

// Fixed categorical order (dataviz skill, `references/palette.md`) — validated
// against this app's dark chart surface (--bg2 #1c2a24): worst adjacent CVD
// ΔE 8.4, worst adjacent normal-vision ΔE 19.3, all slots >=3:1 contrast.
// Slot ORDER is the CVD-safety mechanism, so it is never re-sorted or cycled
// per-render — role N always gets palette[N]. A role past the 8th slot
// (unseen in live data as of T#######) folds into one "Other" segment rather
// than generating a 9th hue.
const ROLE_PALETTE = [
  "#3987e5", // blue
  "#d95926", // orange
  "#199e70", // aqua
  "#c98500", // yellow
  "#d55181", // magenta
  "#008300", // green
  "#9085e9", // violet
  "#e66767", // red
];
const OTHER_COLOR = "var(--muted)";
const OTHER_LABEL = "Other";

type StackSegment = {
  key: string;
  label: string;
  value: number;
  color: string;
};

/** One segment per role for a single period, folding past-8th roles into "Other". */
function buildSegments(
  roles: CsuiteTalliesPayload["roles"],
  period: CsuiteTallyPeriod,
): StackSegment[] {
  const head = roles.slice(0, ROLE_PALETTE.length).map((r, i) => ({
    key: r.key,
    label: r.label,
    value: r[period],
    color: ROLE_PALETTE[i],
  }));
  const rest = roles.slice(ROLE_PALETTE.length);
  if (!rest.length) return head;
  const otherTotal = rest.reduce((sum, r) => sum + r[period], 0);
  return [
    ...head,
    { key: "__other", label: OTHER_LABEL, value: otherTotal, color: OTHER_COLOR },
  ];
}

/**
 * Top-of-dash panel (T#######; stacked-bar rendering T#######): tasks
 * completed per day/week/month, tallied by C-suite role with a full
 * desk-subtree rollup (public.csuite_task_tallies). One stacked bar per
 * period, each stack segment a role's contribution — replaces the earlier
 * period-toggle + flat-tiles presentation so all three periods are visible
 * at once. Roles are discovered live from the projects org tree — never a
 * hardcoded list — so a role the operator adds or retires later just shows up (or
 * disappears); the fixed palette order is keyed by array position, not name.
 */
export function CsuiteTalliesPanel() {
  const [data, setData] = useState<CsuiteTalliesPayload>(() =>
    emptyCsuiteTallies(),
  );
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<{ ok: boolean; data: CsuiteTalliesPayload }>(
        "/cockpit/api/csuite-tallies",
      );
      setData(res.data ?? emptyCsuiteTallies());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const byPeriod = useMemo(
    () =>
      PERIODS.map((p) => ({
        period: p,
        segments: buildSegments(data.roles, p.key),
      })),
    [data.roles],
  );

  const legend = useMemo(() => {
    const head = data.roles.slice(0, ROLE_PALETTE.length).map((r, i) => ({
      key: r.key,
      label: r.label,
      color: ROLE_PALETTE[i],
    }));
    if (data.roles.length > ROLE_PALETTE.length) {
      head.push({ key: "__other", label: OTHER_LABEL, color: OTHER_COLOR });
    }
    return head;
  }, [data.roles]);

  return (
    <section className="dash-band" aria-label="Completed tasks by C-suite role">
      <div className="dash-band-head">
        <h2>Completed tasks by C-suite role</h2>
      </div>

      {error ? (
        <div className="error" style={{ marginBottom: "1rem" }}>
          {error}
        </div>
      ) : null}

      {!loading && !error && !data.roles.length ? (
        <p className="muted dash-empty">
          No active C-suite role desks found in the org tree.
        </p>
      ) : (
        <>
          <StackedBarCard
            title="Tasks completed (day / week / month)"
            labelKey="period"
            layout="horizontal"
            height={190}
            series={legend.map((l) => ({ key: l.key, label: l.label, color: l.color }))}
            data={byPeriod.map(({ period, segments }) => ({
              period: period.label,
              ...Object.fromEntries(segments.map((sg) => [sg.key, sg.value])),
            }))}
            hrefFor={() => "/tasks?status=done"}
          />
        </>
      )}
    </section>
  );
}
