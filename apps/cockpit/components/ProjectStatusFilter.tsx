"use client";

import {
  PROJECT_STATUS_FILTER_OPTIONS,
  PROJECT_STATUS_LABELS,
  type ProjectStatus,
  type ProjectStatusFilterValue,
} from "@/lib/projects";

/**
 * Master status chip bar for the Projects surface — same control shape as
 * DomainFilter (the operator, 2026-08-11): All | Active | Paused | Stuck | Completed |
 * Cancelled. Single-select; default on the board is Active.
 */
export function ProjectStatusFilter({
  value,
  onChange,
}: {
  value: ProjectStatusFilterValue;
  onChange: (v: ProjectStatusFilterValue) => void;
}) {
  return (
    <div className="status-filter" role="group" aria-label="Project status">
      {PROJECT_STATUS_FILTER_OPTIONS.map((s) => (
        <button
          key={s}
          type="button"
          data-s={s === "all" ? undefined : s}
          className={value === s ? "active" : undefined}
          onClick={() => onChange(s)}
        >
          {s === "all" ? "All" : PROJECT_STATUS_LABELS[s as ProjectStatus]}
        </button>
      ))}
    </div>
  );
}
