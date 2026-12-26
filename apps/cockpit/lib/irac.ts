/**
 * IRAC field helpers. metadata.irac is producer JSON — historically
 * string | string[], but T####### minted analysis as an array of objects.
 * These helpers never throw on unexpected shapes.
 */

export type IracText = string | string[];

export type Irac = {
  issue?: unknown;
  rules?: unknown;
  analysis?: unknown;
  conclusion?: unknown;
  confidence?: string;
};

export type CalendarCandidate = {
  calendar_event_id: string;
  calendar_summary: string | null;
  calendar_occurred_at: string | null;
  score: number | null;
};

export type MeetingNoteAnalysis = {
  note_id: string;
  note_summary: string | null;
  note_occurred_at: string | null;
  candidates: CalendarCandidate[];
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** Keep only string points. Object cells (T####### analysis rows) are skipped. */
export function iracPoints(text: unknown, splitSemis: boolean): string[] {
  if (text == null) return [];
  const raw: unknown[] = Array.isArray(text)
    ? text
    : typeof text === "string"
      ? text.split(/\n+|\s[-•]\s+/)
      : [];
  const lines = raw
    .filter((s): s is string => typeof s === "string")
    .map((s) => s.trim().replace(/^[-•]\s+/, ""))
    .filter(Boolean);
  if (lines.length !== 1 || !splitSemis) return lines;
  return lines[0]
    .split(/;\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function iracFirstLine(text: unknown): string {
  if (Array.isArray(text)) {
    const first = text[0];
    return typeof first === "string" ? first.trim() : "";
  }
  if (typeof text !== "string" || !text) return "";
  return (text.split(/\n+/)[0] || "").trim();
}

function parseCandidate(v: unknown): CalendarCandidate | null {
  const row = asRecord(v);
  if (!row) return null;
  const id = asString(row.calendar_event_id);
  if (!id || !UUID_RE.test(id)) return null;
  const scoreRaw = row.score;
  return {
    calendar_event_id: id,
    calendar_summary: asString(row.calendar_summary),
    calendar_occurred_at: asString(row.calendar_occurred_at),
    score: typeof scoreRaw === "number" && Number.isFinite(scoreRaw) ? scoreRaw : null,
  };
}

/**
 * T####### (and any later producer) stores analysis as
 * [{note_id, note_summary, note_occurred_at, candidates:[{calendar_event_id,...}]}].
 * Returns null when the field is ordinary prose / string[].
 */
export function parseMeetingNoteAnalysis(value: unknown): MeetingNoteAnalysis[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const notes: MeetingNoteAnalysis[] = [];
  for (const item of value) {
    const row = asRecord(item);
    if (!row) return null;
    const noteId = asString(row.note_id);
    if (!noteId || !UUID_RE.test(noteId)) return null;
    const candidates = Array.isArray(row.candidates)
      ? row.candidates.map(parseCandidate).filter((c): c is CalendarCandidate => Boolean(c))
      : [];
    notes.push({
      note_id: noteId,
      note_summary: asString(row.note_summary),
      note_occurred_at: asString(row.note_occurred_at),
      candidates,
    });
  }
  return notes;
}
