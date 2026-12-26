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
] as const;

export type HomeBriefSectionKey = (typeof HOME_BRIEF_SECTION_KEYS)[number];

export type HomeBriefSection = {
  items: Record<string, unknown>[];
  source_ids: string[];
  computed_at: string | null;
  unavailable: boolean;
};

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
  return { items, source_ids, computed_at, unavailable };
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