/**
 * T####### — the a-b-c option convention for `cockpit_question` cards, shared
 * by every approve surface (/deck SwipeCard, /approvals list + bulk, desk
 * rows, the approvals drawer) and by the server guard on the approve routes.
 *
 * Convention (design doc §6.3, first implemented in SwipeCard 2026-07-24):
 *   - options live in `metadata.options: string[]`, with
 *     `item_snapshot.options: string[]` as the fallback for producers that only
 *     populate the snapshot;
 *   - picking an option is an APPROVE whose `decision_notes` starts with
 *     `selected: <option>`; any typed note goes on the following line(s).
 * The DB (`trg_approvals_question_selected_option`) parses that prefix into
 * `metadata.selected_option = {index, text}`.
 *
 * No imports: node tests load this file directly.
 */

export const QUESTION_ITEM_TYPE = "cockpit_question";
export const SELECTED_PREFIX = "selected:";

type OptionSource = {
  item_type?: string | null;
  metadata?: Record<string, unknown> | null;
  item_snapshot?: Record<string, unknown> | null;
};

/** The card's options (non-empty strings, in order), or null when it has none. */
export function approvalOptions(a: OptionSource | null | undefined): string[] | null {
  if (!a) return null;
  const fromMeta = a.metadata?.options;
  const fromSnap = a.item_snapshot?.options;
  const raw = Array.isArray(fromMeta) && fromMeta.length
    ? fromMeta
    : Array.isArray(fromSnap) && fromSnap.length
      ? fromSnap
      : null;
  if (!raw) return null;
  const strs = raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
  return strs.length ? strs : null;
}

/** A `cockpit_question` card that carries options: approve only by picking one. */
export function isOptionQuestion(a: OptionSource | null | undefined): boolean {
  return a?.item_type === QUESTION_ITEM_TYPE && approvalOptions(a) !== null;
}

/** decision_notes for an option pick: `selected: <option>`, then the typed note. */
export function optionDecisionNote(option: string, note?: string | null): string {
  const head = `${SELECTED_PREFIX} ${option.trim()}`;
  const extra = (note ?? "").trim();
  return extra ? `${head}\n${extra}` : head;
}

/** True when a note records an option pick (the server guard's test). */
export function hasSelectedPrefix(note: string | null | undefined): boolean {
  return typeof note === "string" && note.trimStart().toLowerCase().startsWith(SELECTED_PREFIX);
}

/**
 * Which option a `selected:` note picked: the longest option the remainder
 * starts with (case-insensitive), so "selected: Ship it now — after QA" still
 * matches the option "Ship it now". Null when nothing matches.
 */
export function parseSelectedOption(
  note: string | null | undefined,
  options: string[] | null,
): { index: number; text: string } | null {
  if (!options?.length || !hasSelectedPrefix(note)) return null;
  const rest = String(note).trimStart().slice(SELECTED_PREFIX.length).trim().toLowerCase();
  let bestIndex = -1;
  let bestLen = 0;
  for (let i = 0; i < options.length; i++) {
    const o = options[i].trim().toLowerCase();
    if (o && rest.startsWith(o) && o.length > bestLen) {
      bestIndex = i;
      bestLen = o.length;
    }
  }
  return bestIndex >= 0 ? { index: bestIndex, text: options[bestIndex] } : null;
}

/** Why an approve must be refused (422), or null when it may proceed. */
export function optionApproveViolation(
  a: OptionSource | null | undefined,
  status: string,
  note: string | null | undefined,
): string | null {
  if (status !== "approved" || !isOptionQuestion(a)) return null;
  if (hasSelectedPrefix(note)) return null;
  return "this question card has options: approve by picking one (decision_notes must start with 'selected: <option>')";
}

/** Asking context stamped on a question card at creation (DB trigger). */
export type QuestionOrigin = {
  work_item_id?: string | null;
  work_item_short_id?: string | null;
  task_id?: string | null;
  task_short_id?: string | null;
  runtime_id?: string | null;
  session_ref?: string | null;
  session_kind?: string | null;
};

export function questionOrigin(
  a: OptionSource | null | undefined,
): { origin: QuestionOrigin | null; missing: boolean } {
  if (a?.item_type !== QUESTION_ITEM_TYPE) return { origin: null, missing: false };
  const raw = a.metadata?.origin;
  const origin = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as QuestionOrigin) : null;
  return { origin, missing: a.metadata?.origin_missing === true };
}
