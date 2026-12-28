/** Stroke icons for the Concept A task drawer (T#######) — paths from the approved mockup. */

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
  qa: "M12 2 4 5v6c0 5 4 9 8 11 4-2 8-6 8-11V5ZM8.5 11.5l2.5 2.5 4.5-5",
  chat: "M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-6 4V6a2 2 0 0 1 2-2ZM7 9h10M7 13h6",
  review: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  branch:
    "M6 8v8m0-8a2.5 2.5 0 1 1 0-5 2.5 2.5 0 1 1 0 5Zm0 8a2.5 2.5 0 1 1 0 5 2.5 2.5 0 1 1 0-5Zm12-1V9a4 4 0 0 0-4-4h-3m3-3-3 3 3 3m4 7a2.5 2.5 0 1 1 0 5 2.5 2.5 0 1 1 0-5Z",
  edit: "M4 16 16 4a2.8 2.8 0 0 1 4 4L8 20l-5 1ZM14 6l4 4",
  plus: "M12 4v16M4 12h16",
  move: "M3 7h17l-4-4m5 14H4l4 4",
  stop: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M6 6l12 12",
  person: "M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2",
  grid: "M3 4h7v16H3ZM14 4h7v16h-7Z",
  send: "M21 3 3 10l8 3 3 8ZM11 13 21 3",
  lock: "M6 10h12v11H6ZM8 10V7a4 4 0 1 1 8 0v3",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5m0-9v.5",
  mail: "M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM3 7l9 6 9-6",
  calendar:
    "M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM7 3v4m10-4v4M3 10h18M7 14h3m4 0h3M7 17h3",
  filter: "M3 6h18M6 12h12M9 18h6",
  comment: "M4 5h16v11H8l-4 4ZM8 9h8M8 12h5",
  approval: "M9 11l3 3 8-8M20 12v7a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h11",
  shield: "M12 2 4 5v6c0 5 4 9 8 11 4-2 8-6 8-11V5Z",
  activity: "M3 12h4l3-8 4 16 3-8h4",
  // T#######: a meeting — two people at a table.
  meeting:
    "M8 9a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Zm8 0a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5ZM3 16a5 5 0 0 1 9-3 5 5 0 0 1 9 3M2 19h20",
  promote: "M12 19V5m-6 6 6-6 6 6",
  decision: "M12 3v18M5 8h14M7 8l-3 7h6ZM17 8l-3 7h6Z",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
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
