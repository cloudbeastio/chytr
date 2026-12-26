/**
 * T####### — "Add to home" goals (the operator, 2026-12-23): up to 3 metrics the
 * signed-in user picks on /goals, shown on Home in the order they were added.
 *
 * Pure helpers only, so the rules are unit-testable without a browser.
 *
 * Stored as an ordered list of metric keys in the user's own auth
 * user_metadata (`cockpit_home_goals`), the same pattern as `cockpit_pins`
 * (lib/navPrefs.ts). user_metadata is user-writable: this is a UI preference
 * only and is never used for authorization.
 *
 * Keyed on `metric_key`, not charter_measures.id: every new charter version
 * mints new measure ids and would silently drop the choice.
 */

export const HOME_GOALS_USER_PREF_KEY = "cockpit_home_goals";
export const MAX_HOME_GOALS = 3;

/** metric_catalog keys look like `cro.qualified_meetings_weekly`. */
const KEY_RE = /^[a-z0-9][a-z0-9_.:-]{0,119}$/i;

export function isMetricKey(v: unknown): v is string {
  return typeof v === "string" && KEY_RE.test(v);
}

/** Coerce stored data into a valid, de-duplicated list of at most 3 keys,
 * keeping the order it was saved in. Anything else is dropped. */
export function sanitizeHomeGoals(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) {
    const k = typeof item === "string" ? item.trim() : item;
    if (!isMetricKey(k) || out.includes(k)) continue;
    out.push(k);
    if (out.length >= MAX_HOME_GOALS) break;
  }
  return out;
}

export function isOnHome(goals: string[], key: string): boolean {
  return goals.includes(key);
}

export type HomeGoalToggle =
  | { ok: true; goals: string[]; added: boolean }
  | { ok: false; goals: string[]; reason: "full" | "invalid" };

/**
 * Add to the end (keeps the order the user built) or remove. At the cap an
 * add is REFUSED — it never silently drops another goal.
 */
export function toggleHomeGoal(goals: string[], key: string): HomeGoalToggle {
  const cur = sanitizeHomeGoals(goals);
  if (!isMetricKey(key)) return { ok: false, goals: cur, reason: "invalid" };
  if (cur.includes(key)) return { ok: true, goals: cur.filter((k) => k !== key), added: false };
  if (cur.length >= MAX_HOME_GOALS) return { ok: false, goals: cur, reason: "full" };
  return { ok: true, goals: [...cur, key], added: true };
}

export const HOME_GOALS_FULL_MESSAGE = `Home shows up to ${MAX_HOME_GOALS} goals. Remove one first.`;

/** "2 of 3 on Home". */
export function homeGoalsCountLine(n: number): string {
  return `${Math.min(Math.max(n, 0), MAX_HOME_GOALS)} of ${MAX_HOME_GOALS} on Home`;
}

/**
 * Whether the toggle renders for a metric: hidden for metrics that aren't
 * available yet, unless the metric is already on Home (so it can be removed).
 */
export function showHomeGoalToggle(
  availability: string | null | undefined,
  onHome: boolean,
): boolean {
  return onHome || availability !== "not_yet_available";
}

// ---------------------------------------------------------------------------
// Which charter measure supplies a chosen metric's target / period / filters
// ---------------------------------------------------------------------------

export type HomeGoalMeasureCandidate = {
  charter_id: string;
  charter_status: string;
  metric_key: string;
  target: number | string | null;
  sort_order: number | null;
};

function hasTarget(v: unknown): boolean {
  if (v === null || v === undefined || v === "") return false;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n);
}

/**
 * A metric can sit on several charters. Pick: published before draft, then
 * one with a target, then the charter's sort_order, then charter_id for a
 * stable tiebreak. Null when the metric is on no charter (it still renders,
 * without a target).
 */
export function chooseHomeGoalMeasure<T extends HomeGoalMeasureCandidate>(
  rows: T[],
  metricKey: string,
): T | null {
  const mine = rows.filter((r) => r.metric_key === metricKey);
  if (!mine.length) return null;
  const statusRank = (s: string) => (s === "published" ? 0 : 1);
  return [...mine].sort(
    (a, b) =>
      statusRank(a.charter_status) - statusRank(b.charter_status) ||
      Number(hasTarget(b.target)) - Number(hasTarget(a.target)) ||
      (a.sort_order ?? 9999) - (b.sort_order ?? 9999) ||
      a.charter_id.localeCompare(b.charter_id),
  )[0];
}

/**
 * How a goal card shows its number:
 *  - `progress`  — higher-is-better with a positive target: bar + remaining;
 *  - `versus`    — lower-is-better (or a non-positive target): value vs
 *                  target, no "remaining" bar;
 *  - `no-target` — value only, "No target set", no bar.
 * Never invents a target or a zero.
 */
export type HomeGoalDisplay = "progress" | "versus" | "no-target";

export function homeGoalDisplay(
  direction: string | null | undefined,
  target: number | null | undefined,
): HomeGoalDisplay {
  if (target === null || target === undefined || !Number.isFinite(target)) return "no-target";
  if ((direction || "up") === "down") return "versus";
  return target > 0 ? "progress" : "versus";
}
