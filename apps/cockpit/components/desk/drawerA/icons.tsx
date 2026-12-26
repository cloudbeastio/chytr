/** Stroke icons for the desk drawer Concept A (T#######) — paths from the approved mockup. */

const PATHS = {
  arrow: "M6 18 18 6M6 6h12v12",
  right: "M9 5l7 7-7 7",
  down: "M5 9l7 7 7-7",
  back: "M19 12H5m7-7-7 7 7 7",
  x: "M6 6l12 12M18 6 6 18",
  check: "M4 12l5 5L20 6",
  session:
    "M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM7 9l3 3-3 3m6 0h4",
  file: "M5 3a1 1 0 0 1 1-1h8l5 5v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1ZM14 2v6h5M9 12h6m-6 4h4",
  chat: "M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-6 4V6a2 2 0 0 1 2-2ZM7 9h10M7 13h6",
  edit: "M4 16 16 4a2.8 2.8 0 0 1 4 4L8 20l-5 1ZM14 6l4 4",
  person: "M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2",
  grid: "M3 4h7v16H3ZM14 4h7v16h-7Z",
  pin: "m15 3 6 6-3 1-5 5-1 4-7-7 4-1 5-5ZM9 15l-6 6",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5m0-9v.5",
  lock: "M6 10h12v11H6ZM8 10V7a4 4 0 1 1 8 0v3",
  work: "M4 7h16v12H4ZM8 7V5h8v2",
  clock: "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0",
} as const;

export type DdIconName = keyof typeof PATHS;

export function DdIcon({ name, size = 16 }: { name: DdIconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
