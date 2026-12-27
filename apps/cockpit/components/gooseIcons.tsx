/**
 * Goose look icons (T#######, part 1). Inline SVGs, no icon deps — same
 * convention as navSectionIcons.tsx. Paths match the reference prototype
 * "Cockpit · A day with Goose" (24px grid, 1.7 stroke).
 */

import type { ReactNode } from "react";

type IconProps = { className?: string; size?: number };

function Svg({
  className,
  size = 17,
  children,
}: IconProps & { children: ReactNode }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
    >
      {children}
    </svg>
  );
}

export function IconHome(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M3 10 12 3l9 7v10H15v-7H9v7H3Z" />
    </Svg>
  );
}

export function IconInbox(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M2 13l4-9h12l4 9v7H2ZM2 13h6l2 3h4l2-3h6" />
    </Svg>
  );
}

export function IconFolder(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M3 6h7l2 2h9v12H3ZM3 6V4h7l2 2h7v2" />
    </Svg>
  );
}

export function IconOrgChart(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M9 3h6v5H9ZM3 16h6v5H3ZM15 16h6v5h-6ZM12 8v4m-6 4v-4h12v4" />
    </Svg>
  );
}

export function IconArrowRight(p: IconProps) {
  return (
    <Svg size={14} {...p}>
      <path d="M4 12h16m-6-6 6 6-6 6" />
    </Svg>
  );
}

export function IconChevronRight(p: IconProps) {
  return (
    <Svg size={14} {...p}>
      <path d="m9 6 6 6-6 6" />
    </Svg>
  );
}

export function IconPage(p: IconProps) {
  return (
    <Svg size={16} {...p}>
      <path d="M5 2h10l4 4v16H5ZM14 2v5h5M9 12h6M9 16h4" />
    </Svg>
  );
}

/** Icon per FOUR_DESTINATIONS key (capabilityRegistry.ts). */
export const DESTINATION_ICONS = {
  home: IconHome,
  inbox: IconInbox,
  work: IconFolder,
  organization: IconOrgChart,
} as const;

/** Brand glyph: the cloud next to "Cockpit" in the reference rail. */
export function IconCloud(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M7 18.5h10.25a4.25 4.25 0 0 0 .6-8.46A6 6 0 0 0 6.3 11.1 3.75 3.75 0 0 0 7 18.5Z" />
    </Svg>
  );
}

/** Chat bubble — matches GooseBar docked toolbar (goose-bar-chat). */
export function IconGooseChat({ className, size = 16 }: IconProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4 5h16v11H9l-5 4z" />
    </svg>
  );
}

/** Voice waveform — matches GooseBar docked Talk button (goose-bar-talk). */
export function IconGooseTalk({ className, size = 16 }: IconProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
    </svg>
  );
}

/** Speaker — VoiceControls deck read-aloud (monochrome stroke, currentColor). */
export function IconGooseReadAloud({ className, size = 16 }: IconProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M11 5 6 9H4v6h2l5 4V5z" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
    </svg>
  );
}

export function IconRefresh(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M20 11a8 8 0 1 0-2.3 5.7" />
      <path d="M20 4v7h-7" />
    </Svg>
  );
}

/** Clock with a back arrow — Approvals History tab (T#######). */
export function IconHistory(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M3.5 12a8.5 8.5 0 1 0 2.5-6" />
      <path d="M3 3.5V8h4.5" />
      <path d="M12 7.5V12l3 2" />
    </Svg>
  );
}

export function IconPlus(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M12 5v14M5 12h14" />
    </Svg>
  );
}

export function IconFilter(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M4 5h16l-6 7.5V19l-4 2v-8.5Z" />
    </Svg>
  );
}
