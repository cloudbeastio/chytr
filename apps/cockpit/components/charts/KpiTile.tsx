"use client";

import Link from "next/link";

export type KpiKind = "good" | "warn" | "crit";

/**
 * Big number + delta vs the prior period. `prev` omitted → no delta line.
 * `lowerIsBetter` flips the delta colour (overdue going down is good).
 */
export function KpiTile({
  label,
  value,
  prev,
  href,
  kind,
  sub,
  lowerIsBetter = false,
}: {
  label: string;
  value: string | number;
  prev?: number | null;
  href: string;
  kind?: KpiKind;
  sub?: string;
  lowerIsBetter?: boolean;
}) {
  const n = typeof value === "number" ? value : null;
  const delta = n != null && prev != null ? n - prev : null;
  const good = delta == null || delta === 0 ? null : lowerIsBetter ? delta < 0 : delta > 0;
  return (
    <Link className="tile dash-tile-link kpi-tile" href={href}>
      <div className={`n ${kind || ""}`}>{value}</div>
      <div className="l">{label}</div>
      {sub ? <div className="muted kpi-sub">{sub}</div> : null}
      {delta != null ? (
        <div
          className={`kpi-delta ${good == null ? "" : good ? "kpi-delta-good" : "kpi-delta-bad"}`}
          title={`Prior period: ${prev}`}
        >
          {delta === 0 ? "– 0" : `${delta > 0 ? "▲" : "▼"} ${Math.abs(delta)}`}
          <span className="muted"> vs prior</span>
        </div>
      ) : null}
    </Link>
  );
}
