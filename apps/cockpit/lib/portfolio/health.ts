/** Portfolio health display rules (T####### B1). DISPLAY ONLY — label from server. */

import {
  normalizePortfolioHealthLabel,
  type PortfolioHealth,
  type PortfolioHealthLabel,
} from "./types.ts";

export type HealthTone = "danger" | "warn" | "muted" | "ok";

const LABEL_SORT_RANK: Record<PortfolioHealthLabel, number> = {
  blocked: 0,
  at_risk: 1,
  unknown: 2,
  on_track: 3,
};

const LABEL_DISPLAY: Record<PortfolioHealthLabel, string> = {
  blocked: "Blocked",
  at_risk: "At risk",
  on_track: "On track",
  unknown: "Unknown",
};

const REASON_DISPLAY: Record<string, string> = {
  not_defined: "Not defined",
  stale: "Stale",
};

export function healthSortRank(label: string): number {
  const norm = normalizePortfolioHealthLabel(label);
  return LABEL_SORT_RANK[norm];
}

export function healthLabelDisplay(label: string): string {
  const norm = normalizePortfolioHealthLabel(label);
  return LABEL_DISPLAY[norm];
}

export function healthReasonDisplay(reason: string): string {
  const key = reason.trim().toLowerCase();
  if (REASON_DISPLAY[key]) return REASON_DISPLAY[key];
  if (!reason.trim()) return "";
  return reason.trim();
}

export function healthTone(label: string): HealthTone {
  const norm = normalizePortfolioHealthLabel(label);
  switch (norm) {
    case "blocked":
      return "danger";
    case "at_risk":
      return "warn";
    case "on_track":
      return "ok";
    case "unknown":
      return "muted";
    default: {
      const _exhaustive: never = norm;
      return _exhaustive;
    }
  }
}

/** One-line health summary for a row: label · reason (§4.4). */
export function formatHealthSummary(health: PortfolioHealth): string {
  const label = healthLabelDisplay(health.label);
  const reason = healthReasonDisplay(health.reason);
  return reason ? `${label} · ${reason}` : label;
}

export function comparePortfolioRows(
  a: { health: PortfolioHealth; next_outcome: { target_date: string | null } | null; project: { id: string } },
  b: { health: PortfolioHealth; next_outcome: { target_date: string | null } | null; project: { id: string } },
): number {
  const ra = healthSortRank(a.health.label);
  const rb = healthSortRank(b.health.label);
  if (ra !== rb) return ra - rb;
  const da = a.next_outcome?.target_date ?? "";
  const db = b.next_outcome?.target_date ?? "";
  if (da !== db) return da.localeCompare(db);
  return a.project.id.localeCompare(b.project.id);
}