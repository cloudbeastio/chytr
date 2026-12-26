/** Small inline SVGs for cockpit sidebar section headers. No icon deps. */

import type { ReactNode } from "react";

type IconProps = { className?: string };

function Svg({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <svg
      className={className}
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  );
}

export function IconQuick({ className }: IconProps) {
  return (
    <Svg className={className}>
      <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
    </Svg>
  );
}

export function IconSales({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M3 3v18h18" />
      <path d="M7 14l4-4 4 4 5-6" />
    </Svg>
  );
}

export function IconWork({ className }: IconProps) {
  return (
    <Svg className={className}>
      <rect x="2" y="7" width="20" height="14" rx="2" />
      <path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2" />
    </Svg>
  );
}

export function IconRelationships({ className }: IconProps) {
  return (
    <Svg className={className}>
      <circle cx="9" cy="8" r="3" />
      <circle cx="17" cy="10" r="2.5" />
      <path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" />
      <path d="M14.5 20c.3-2.2 2-4 4.5-4 .7 0 1.4.1 2 .4" />
    </Svg>
  );
}

export function IconAgents({ className }: IconProps) {
  return (
    <Svg className={className}>
      <rect x="4" y="8" width="16" height="10" rx="2" />
      <circle cx="9" cy="13" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="15" cy="13" r="1.2" fill="currentColor" stroke="none" />
      <path d="M12 8V5" />
      <circle cx="12" cy="4" r="1.2" />
    </Svg>
  );
}

export function IconAdmin({ className }: IconProps) {
  return (
    <Svg className={className}>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </Svg>
  );
}

export function IconAutomations({ className }: IconProps) {
  return (
    <Svg className={className}>
      <polyline points="4 7 4 4 20 4 20 7" />
      <line x1="9" y1="20" x2="15" y2="20" />
      <line x1="12" y1="4" x2="12" y2="20" />
      <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconMarketing({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M3 11l18-7-7 18-2-8-8-2-1-1z" />
    </Svg>
  );
}

export function IconSupport({ className }: IconProps) {
  return (
    <Svg className={className}>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="3.5" />
      <path d="M5.6 5.6l3.9 3.9M14.5 14.5l3.9 3.9M18.4 5.6l-3.9 3.9M9.5 14.5l-3.9 3.9" />
    </Svg>
  );
}

export const NAV_SECTION_ICONS = {
  Quick: IconQuick,
  Sales: IconSales,
  Work: IconWork,
  Support: IconSupport,
  Relationships: IconRelationships,
  Agents: IconAgents,
  Marketing: IconMarketing,
  Automations: IconAutomations,
  Admin: IconAdmin,
} as const;

export type NavSectionKey = keyof typeof NAV_SECTION_ICONS;
