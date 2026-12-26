"use client";

import {
  PROJECT_TYPE_FILTER_OPTIONS,
  PROJECT_TYPE_LABELS,
  type ProjectType,
  type ProjectTypeFilterValue,
} from "@/lib/projects";

/** Chip bar for project_type (W1 DoD-W1-UI-004) — All | root | role | … */
export function ProjectTypeFilter({
  value,
  onChange,
}: {
  value: ProjectTypeFilterValue;
  onChange: (v: ProjectTypeFilterValue) => void;
}) {
  return (
    <div className="status-filter" role="group" aria-label="Project type">
      {PROJECT_TYPE_FILTER_OPTIONS.map((t) => (
        <button
          key={t}
          type="button"
          className={value === t ? "active" : undefined}
          onClick={() => onChange(t)}
        >
          {t === "all" ? "All types" : PROJECT_TYPE_LABELS[t as ProjectType]}
        </button>
      ))}
    </div>
  );
}
