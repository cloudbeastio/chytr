"use client";

import { useDomains } from "@/components/DomainsProvider";

/** DB-wall domain chip: color/label/initial come from the catalog (inline). */
export function DomainChip({ code }: { code: string | null | undefined }) {
  const { domainColor, domainInitial } = useDomains();
  if (!code) return null;
  const c = domainColor(code);
  return (
    <span
      className="chip"
      style={{
        color: c,
        borderColor: `color-mix(in srgb, ${c} 35%, transparent)`,
      }}
    >
      {domainInitial(code)}
    </span>
  );
}
