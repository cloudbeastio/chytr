"use client";

import { useDomains } from "@/components/DomainsProvider";
import type { Domain } from "@/lib/domain";

// Filters list EVERY catalog domain, archived included — a filter narrows
// existing data, it doesn't write a new value, so historical rows stay findable.
export function DomainFilter({
  value,
  onChange,
}: {
  value: "all" | Domain;
  onChange: (v: "all" | Domain) => void;
}) {
  const { allDomainOptions, domainColor, domainLabel } = useDomains();
  const options: Array<"all" | Domain> = ["all", ...allDomainOptions()];
  return (
    <div className="domain-filter" role="group" aria-label="Domain filter">
      {options.map((d) => (
        <button
          key={d}
          type="button"
          data-d={d === "all" ? undefined : d}
          className={value === d ? "active" : undefined}
          style={value === d && d !== "all" ? { color: domainColor(d) } : undefined}
          onClick={() => onChange(d)}
        >
          {d === "all" ? "All" : domainLabel(d)}
        </button>
      ))}
    </div>
  );
}
