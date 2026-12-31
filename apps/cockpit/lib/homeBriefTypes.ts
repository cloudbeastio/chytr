/**
 * Home brief read model (T####### E). Mirrors §3.4 `home_brief_read` JSON.
 * Importable from node tests (relative `.ts` paths, no path aliases).
 */

export const HOME_BRIEF_SECTION_KEYS = [
  "priorities",
  "decisions_ready",
  "meetings",
  "goals_at_risk",
  "goose_verified",
  "since_last_visit",
  "escalations",
  // T####### — "Your open tasks". An older payload without it parses to an
  // empty section, which Home hides.
  "my_open_tasks",
] as const;

export type HomeBriefSectionKey = (typeof HOME_BRIEF_SECTION_KEYS)[number];

export type HomeBriefSection = {
  items: Record<string, unknown>[];
  source_ids: string[];
  computed_at: string | null;
  unavailable: boolean;
  /**
   * T####### — since_last_visit only: tasks whose status changed in the
   * window, each once under its current status. null when the payload has
   * none (an older `home_brief_read`, or another section).
   */
  status_counts?: HomeBriefStatusCounts | null;
  /**
   * T####### — my_open_tasks only: the viewer's own open tasks by current
   * status, every matching task. null when the payload has none.
   */
  open_counts?: HomeBriefOpenCounts | null;
};

/** T####### — the summary line's order and labels. */
export const HOME_STATUS_COUNT_KEYS = [
  ["todo", "Todo"],
  ["doing", "Doing"],
  ["qa", "QA"],
  ["stuck", "Stuck"],
  ["review", "Review"],
  ["done", "Done"],
] as const;

export type HomeStatusCountKey = (typeof HOME_STATUS_COUNT_KEYS)[number][0];

export type HomeBriefStatusCounts = Record<HomeStatusCountKey, number>;

/** Reads `status_counts`; a missing or malformed value reads as null, a missing key as 0. */
export function parseStatusCounts(raw: unknown): HomeBriefStatusCounts | null {
  const o = asRecord(raw);
  if (!o) return null;
  const out = {} as HomeBriefStatusCounts;
  for (const [key] of HOME_STATUS_COUNT_KEYS) {
    const v = o[key];
    const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : 0;
    out[key] = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }
  return out;
}

/**
 * The summary line: every status in order, zeros included; null when there
 * are no counts or every count is zero (the line is hidden).
 */
export function statusCountsLine(
  counts: HomeBriefStatusCounts | null | undefined,
): { key: HomeStatusCountKey; label: string; count: number }[] | null {
  if (!counts) return null;
  const line = HOME_STATUS_COUNT_KEYS.map(([key, label]) => ({
    key,
    label,
    count: counts[key] ?? 0,
  }));
  return line.some((c) => c.count > 0) ? line : null;
}

/**
 * T####### — "Your open tasks" counts line: its own keys (Backlog, no Done),
 * separate from the Since your last visit line above.
 */
export const HOME_OPEN_COUNT_KEYS = [
  ["backlog", "Backlog"],
  ["todo", "Todo"],
  ["doing", "Doing"],
  ["qa", "QA"],
  ["stuck", "Stuck"],
  ["review", "Review"],
] as const;

export type HomeOpenCountKey = (typeof HOME_OPEN_COUNT_KEYS)[number][0];

export type HomeBriefOpenCounts = Record<HomeOpenCountKey, number>;

function countOf(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : 0;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Reads `open_counts`; a missing or malformed value reads as null, a missing key as 0. */
export function parseOpenCounts(raw: unknown): HomeBriefOpenCounts | null {
  const o = asRecord(raw);
  if (!o) return null;
  const out = {} as HomeBriefOpenCounts;
  for (const [key] of HOME_OPEN_COUNT_KEYS) out[key] = countOf(o[key]);
  return out;
}

/**
 * The open-tasks counts line: every status in order, zeros included; null
 * when there are no counts or the viewer has no open tasks at all.
 */
export function openCountsLine(
  counts: HomeBriefOpenCounts | null | undefined,
): { key: HomeOpenCountKey; label: string; count: number }[] | null {
  if (!counts) return null;
  const line = HOME_OPEN_COUNT_KEYS.map(([key, label]) => ({
    key,
    label,
    count: counts[key] ?? 0,
  }));
  return line.some((c) => c.count > 0) ? line : null;
}

export type HomeBriefPayload = {
  sections: Record<HomeBriefSectionKey, HomeBriefSection>;
  computed_at: string | null;
};

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function parseSection(raw: unknown): HomeBriefSection {
  const o = asRecord(raw);
  const items: Record<string, unknown>[] = [];
  if (Array.isArray(o?.items)) {
    for (const it of o.items) {
      const row = asRecord(it);
      if (row) items.push(row);
    }
  }
  const source_ids: string[] = [];
  if (Array.isArray(o?.source_ids)) {
    for (const id of o.source_ids) {
      if (typeof id === "string") source_ids.push(id);
    }
  }
  const computed_at =
    typeof o?.computed_at === "string" ? o.computed_at : null;
  const unavailable = o?.unavailable === true;
  const status_counts = parseStatusCounts(o?.status_counts);
  const open_counts = parseOpenCounts(o?.open_counts);
  return { items, source_ids, computed_at, unavailable, status_counts, open_counts };
}

export function parseHomeBriefPayload(raw: unknown): HomeBriefPayload | null {
  const top = asRecord(raw);
  if (!top) return null;
  const sectionsRaw = asRecord(top.sections);
  if (!sectionsRaw) return null;
  const sections = {} as Record<HomeBriefSectionKey, HomeBriefSection>;
  for (const key of HOME_BRIEF_SECTION_KEYS) {
    sections[key] = parseSection(sectionsRaw[key]);
  }
  const computed_at =
    typeof top.computed_at === "string" ? top.computed_at : null;
  return { sections, computed_at };
}

export function sectionCollapsed(section: HomeBriefSection): boolean {
  return !section.unavailable && section.items.length === 0;
}