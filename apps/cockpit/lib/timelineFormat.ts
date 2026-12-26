/**
 * Timeline card helpers: executive summary extraction + date-window filters.
 */

export type DateTab =
  | "past"
  | "today"
  | "tomorrow"
  | "this_week"
  | "this_month"
  | "next_week"
  | "all";

/** Timeline strip tabs (Activities uses ACTIVITY_DATE_TABS). */
export const DATE_TABS: Array<{ id: DateTab; label: string }> = [
  { id: "past", label: "Past" },
  { id: "today", label: "Today" },
  { id: "tomorrow", label: "Tomorrow" },
  { id: "this_week", label: "This week" },
  { id: "next_week", label: "Next week" },
  { id: "all", label: "All" },
];

/** Relationships → Activities date windows (Pacific). */
export type ActivityDateTab = "today" | "this_week" | "this_month" | "all";

export const ACTIVITY_DATE_TABS: Array<{ id: ActivityDateTab; label: string }> = [
  { id: "today", label: "Today" },
  { id: "this_week", label: "This week" },
  { id: "this_month", label: "This month" },
  { id: "all", label: "All" },
];

// The whole graph reflects Pacific (the operator, 2026-07-24: "I am Pacific; everything reflects
// this"). Bucket the date tabs by America/Los_Angeles regardless of the viewer's browser
// zone or whether this renders client- or server-side — otherwise a meeting stored at its
// real instant lands in the wrong day for anyone not physically in PT.
const PACIFIC_TZ = "America/Los_Angeles";

/** The instant of 00:00 Pacific on the Pacific calendar day containing `d`. DST-correct. */
export function startOfLocalDay(d: Date): Date {
  const ymd = new Intl.DateTimeFormat("en-CA", {
    timeZone: PACIFIC_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d); // "YYYY-MM-DD" in Pacific
  const [y, m, day] = ymd.split("-").map(Number);
  const asUTC = Date.UTC(y, m - 1, day, 0, 0, 0);
  const laStr = new Date(asUTC).toLocaleString("en-US", { timeZone: PACIFIC_TZ });
  const utcStr = new Date(asUTC).toLocaleString("en-US", { timeZone: "UTC" });
  const offset = new Date(utcStr).getTime() - new Date(laStr).getTime();
  return new Date(asUTC + offset);
}

/**
 * Add `n` Pacific calendar days to a PT-midnight instant, re-snapping to PT midnight so
 * DST days (23h/25h) don't drift the boundary. The +12h slack lands us safely inside the
 * target day before flooring back to its PT midnight.
 */
export function addDays(d: Date, n: number): Date {
  return startOfLocalDay(new Date(d.getTime() + n * 86400000 + 43200000));
}

/** Pacific weekday of `d`: 0=Sun … 6=Sat. */
export function pacificWeekday(d: Date): number {
  const wd = new Intl.DateTimeFormat("en-US", {
    timeZone: PACIFIC_TZ,
    weekday: "short",
  }).format(d);
  return { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[wd] ?? 0;
}

/** Monday-start week containing `d` (Pacific). */
export function startOfWeekMonday(d: Date): Date {
  const day = pacificWeekday(d); // 0=Sun
  const diff = day === 0 ? -6 : 1 - day;
  return addDays(startOfLocalDay(d), diff);
}

/** 00:00 Pacific on the 1st of the Pacific month containing `d`. */
export function startOfMonthPacific(d: Date): Date {
  const ymd = new Intl.DateTimeFormat("en-CA", {
    timeZone: PACIFIC_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d); // "YYYY-MM-DD" in Pacific
  const [y, m] = ymd.split("-").map(Number);
  // Noon UTC on the 1st → startOfLocalDay snaps to that day's PT midnight.
  return startOfLocalDay(new Date(Date.UTC(y, m - 1, 1, 12, 0, 0)));
}

export function dateTabRange(
  tab: DateTab,
  now = new Date(),
): { start: Date; end: Date } | null {
  const today = startOfLocalDay(now);
  switch (tab) {
    case "all":
      return null;
    // Past = (−∞, now) — open-ended start; end exclusive = now.
    case "past":
      return { start: new Date(0), end: now };
    case "today":
      return { start: today, end: addDays(today, 1) };
    case "tomorrow": {
      const t = addDays(today, 1);
      return { start: t, end: addDays(t, 1) };
    }
    case "this_week": {
      const start = startOfWeekMonday(today);
      return { start, end: addDays(start, 7) };
    }
    case "this_month": {
      const start = startOfMonthPacific(today);
      // Next Pacific month: jump ~32d then re-snap to that month's 1st.
      const next = startOfMonthPacific(addDays(start, 32));
      return { start, end: next };
    }
    case "next_week": {
      const thisStart = startOfWeekMonday(today);
      const start = addDays(thisStart, 7);
      return { start, end: addDays(start, 7) };
    }
    default: {
      const _exhaustive: never = tab;
      return _exhaustive;
    }
  }
}

/** "YYYY-MM-DD" of `d` in Pacific — the bucket key for a calendar day cell. */
export function pacificYMD(d: Date | string): string {
  const dt = typeof d === "string" ? new Date(d) : d;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: PACIFIC_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(dt);
}

/** Whether `d` falls on the current Pacific calendar day. */
export function isPacificToday(d: Date | string, now = new Date()): boolean {
  return pacificYMD(d) === pacificYMD(now);
}

/** Whether `a` and `b` fall on the same Pacific calendar day. */
export function isSamePacificDay(a: Date | string, b: Date | string): boolean {
  return pacificYMD(a) === pacificYMD(b);
}

/** Whether `a` and `b` fall in the same Pacific calendar month. */
export function isSamePacificMonth(a: Date, b: Date): boolean {
  return pacificYMD(a).slice(0, 7) === pacificYMD(b).slice(0, 7);
}

/** Day-of-month (1-31) of `d` in Pacific — safe across server/client timezones. */
export function pacificDayNumber(d: Date): number {
  return Number(pacificYMD(d).split("-")[2]);
}

/** `d` shifted by `n` Pacific calendar months, snapped to that month's 1st. */
export function addMonthsPacific(d: Date, n: number): Date {
  const [y, m] = pacificYMD(d).split("-").map(Number);
  const total = (m - 1) + n;
  const targetY = y + Math.floor(total / 12);
  const targetM = ((total % 12) + 12) % 12;
  return startOfLocalDay(new Date(Date.UTC(targetY, targetM, 1, 12, 0, 0)));
}

/** Monday on/before the 1st of the Pacific month containing `d` — the Month grid's first cell. */
export function monthGridStart(d: Date): Date {
  return startOfWeekMonday(startOfMonthPacific(d));
}

/** A `weeks`×7 grid of Pacific day-starts (Monday-first) covering the month containing `d`. */
export function monthGridDays(d: Date, weeks = 6): Date[] {
  const start = monthGridStart(d);
  return Array.from({ length: weeks * 7 }, (_, i) => addDays(start, i));
}

const PACIFIC_MONTH_LABEL: Intl.DateTimeFormatOptions = {
  timeZone: PACIFIC_TZ,
  month: "long",
  year: "numeric",
};

/** e.g. "September 2026" (Pacific). */
export function pacificMonthLabel(d: Date): string {
  return new Intl.DateTimeFormat("en-US", PACIFIC_MONTH_LABEL).format(d);
}

const PACIFIC_DAY_LABEL: Intl.DateTimeFormatOptions = {
  timeZone: PACIFIC_TZ,
  weekday: "short",
  month: "short",
  day: "numeric",
};

/** e.g. "Mon, Sep 22" (Pacific). */
export function pacificDayLabel(d: Date): string {
  return new Intl.DateTimeFormat("en-US", PACIFIC_DAY_LABEL).format(d);
}

/** e.g. "Mon" (Pacific) — the week-strip header's weekday line. */
export function pacificWeekdayLabel(d: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: PACIFIC_TZ,
    weekday: "short",
  }).format(d);
}

const PACIFIC_TIME_LABEL: Intl.DateTimeFormatOptions = {
  timeZone: PACIFIC_TZ,
  hour: "numeric",
  minute: "2-digit",
};

/** e.g. "9:30 AM" (Pacific) — for a compact event chip. */
export function pacificTimeLabel(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  return new Date(t).toLocaleTimeString("en-US", PACIFIC_TIME_LABEL);
}

/** Bounds for Activities `range=` query (subset of DateTab). */
export function activityDateTabRange(
  tab: ActivityDateTab,
  now = new Date(),
): { start: Date; end: Date } | null {
  return dateTabRange(tab, now);
}

export function parseActivityDateTab(
  raw: string | null | undefined,
): ActivityDateTab {
  const t = (raw || "").trim().toLowerCase();
  if (t === "today" || t === "this_week" || t === "this_month" || t === "all") {
    return t;
  }
  return "today";
}

export function inDateTab(
  iso: string | null | undefined,
  tab: DateTab,
  now = new Date(),
): boolean {
  if (tab === "all") return true;
  if (!iso) return false;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return false;
  if (tab === "past") return t < now.getTime();
  const range = dateTabRange(tab, now);
  if (!range) return true;
  return t >= range.start.getTime() && t < range.end.getTime();
}

/** Strip common markdown to plain-ish text for card summaries. */
export function stripMarkdownLite(raw: string): string {
  let s = raw.replace(/\r\n/g, "\n");
  s = s.replace(/```[\s\S]*?```/g, " ");
  s = s.replace(/`([^`]+)`/g, "$1");
  s = s.replace(/!\[[^\]]*\]\([^)]+\)/g, "");
  s = s.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  s = s.replace(/^#{1,6}\s+/gm, "");
  s = s.replace(/(\*\*|__)(.*?)\1/g, "$2");
  s = s.replace(/(\*|_)(.*?)\1/g, "$2");
  s = s.replace(/^>\s?/gm, "");
  s = s.replace(/^[-*+]\s+/gm, "");
  s = s.replace(/^\d+\.\s+/gm, "");
  s = s.replace(/\n{3,}/g, "\n\n");
  return s.trim();
}

/**
 * Pull a short executive summary from brief/meeting markdown body.
 * Prefers Snapshot / Summary / Executive Summary sections.
 */
export function extractExecutiveSummary(
  content: string | null | undefined,
  maxChars = 420,
): string {
  if (!content || !content.trim()) return "";
  const text = content.replace(/\r\n/g, "\n").trim();

  const sectionRes = [
    /(?:^|\n)##\s*Snapshot\s*\n([\s\S]*?)(?=\n##\s|\n#\s|$)/i,
    /(?:^|\n)##\s*Executive summary\s*\n([\s\S]*?)(?=\n##\s|\n#\s|$)/i,
    /(?:^|\n)##\s*Summary\s*\n([\s\S]*?)(?=\n##\s|\n#\s|$)/i,
  ];
  let body = text;
  for (const re of sectionRes) {
    const m = text.match(re);
    if (m?.[1]?.trim()) {
      body = m[1].trim();
      break;
    }
  }

  // Drop leading meta lines that are just title echoes.
  const paragraphs = body
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const picked = paragraphs[0] || body;
  const plain = stripMarkdownLite(picked).replace(/\s+/g, " ").trim();
  if (!plain) return "";
  if (plain.length <= maxChars) return plain;
  return `${plain.slice(0, maxChars - 1).trim()}…`;
}

const PACIFIC_WHEN: Intl.DateTimeFormatOptions = {
  timeZone: PACIFIC_TZ,
  weekday: "short",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
};

/** Pacific date+time for invite "when". */
export function formatPacificWhen(
  iso: string | null | undefined,
): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return new Date(t).toLocaleString("en-US", PACIFIC_WHEN);
}

/** Pacific start–end range. Same-day end drops the date. */
export function formatPacificRange(
  startIso: string | null | undefined,
  endIso: string | null | undefined,
): string | null {
  const start = formatPacificWhen(startIso);
  if (!start) return null;
  if (!endIso) return `${start} PT`;
  const endMs = Date.parse(endIso);
  if (Number.isNaN(endMs)) return start;
  const startDay = startIso
    ? new Date(startIso).toLocaleDateString("en-CA", { timeZone: PACIFIC_TZ })
    : "";
  const endDay = new Date(endIso).toLocaleDateString("en-CA", {
    timeZone: PACIFIC_TZ,
  });
  if (startDay && startDay === endDay) {
    const endTime = new Date(endMs).toLocaleTimeString("en-US", {
      timeZone: PACIFIC_TZ,
      hour: "numeric",
      minute: "2-digit",
    });
    return `${start} – ${endTime} PT`;
  }
  return `${start} – ${formatPacificWhen(endIso)} PT`;
}

/** Hours in a day timeline (0 = 12 AM … 23 = 11 PM). One row per hour. */
export const TIMELINE_HOURS = Array.from({ length: 24 }, (_, i) => i);

/** No end-time data reaches the client yet (fused rows carry only `occurred_at` —
 * see `getCalendarGrid` in `lib/cbmainOps.ts`) — every block renders at this fixed
 * duration until a real end/duration field is threaded through the sync + RPC. */
export const DEFAULT_EVENT_DURATION_MINUTES = 30;

/** Hour-of-day as a Pacific float (9.5 = 9:30 AM PT) — the block's vertical position. */
export function pacificHourFraction(iso: string | null | undefined): number {
  if (!iso) return 0;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return 0;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: PACIFIC_TZ,
    hour: "numeric",
    hour12: false,
    minute: "2-digit",
  }).formatToParts(new Date(t));
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0") % 24;
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return hour + minute / 60;
}

/** e.g. "12 AM", "9 AM", "1 PM" — hour-row label for the shared timeline axis. */
export function hourLabel(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  if (h === 0) return "12 AM";
  if (h === 12) return "12 PM";
  return h < 12 ? `${h} AM` : `${h - 12} PM`;
}

/** Current Pacific hour-of-day as a float, for the "now" line. Pass `now` in tests. */
export function pacificNowFraction(now = new Date()): number {
  return pacificHourFraction(now.toISOString());
}

/**
 * Minimal markdown → React-safe HTML for card summary:
 * **bold**, [label](url), newlines → <br/>. Escapes other HTML.
 */
export function formatSummaryHtml(plainOrMd: string): string {
  const escape = (s: string) =>
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  // Work on escaped text, re-inject allowed marks from original via placeholders.
  let s = plainOrMd.replace(/\r\n/g, "\n");
  const links: string[] = [];
  s = s.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (_m, label, href) => {
    const i = links.length;
    links.push(
      `<a href="${escape(href)}" target="_blank" rel="noreferrer">${escape(label)}</a>`,
    );
    return `\u0000L${i}\u0000`;
  });
  s = escape(s);
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/\n/g, "<br/>");
  s = s.replace(/\u0000L(\d+)\u0000/g, (_m, i) => links[Number(i)] || "");
  return s;
}
