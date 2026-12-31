// Agent wake-ups of a self-hosted install (public.agent_setup_status). Pure; the panel and its tests use it.
export type HourWindow = { timezone: string; slots: { hour: number; dows: number[] }[] };
/** `from` to `to` are the first and last hour in which something may start. */
export type SimpleHours = { from: number; to: number; weekdaysOnly: boolean };

export type AgentWakes = {
  ok: true;
  managed: boolean;
  wakes_on: boolean;
  timezone: string;
  hours: HourWindow | null;
  daily_limit: number | null;
  chief_of_staff_runtime_id: string | null;
  /** "ready", or why the escalation job is off. */
  escalation_wakes: string;
  meeting_runtime_id: string | null;
  agents: {
    id: string;
    name: string;
    kind: string;
    enabled: boolean;
    has_address: boolean;
    has_token: boolean;
    repo_url: string | null;
    pickup_routine: string | null;
    daily_wake_limit: number | null;
    wakes_today: number;
    wakes_left_today: number | null;
    waiting: number;
    last_wake: { at: string; status: string; error: string | null } | null;
  }[];
  next_steps: string[];
};

const WEEKDAYS = [1, 2, 3, 4, 5];
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

/** A night range (22 to 6) wraps around midnight. */
export function windowFromHours(h: SimpleHours, timezone: string): HourWindow {
  const slots = [];
  for (let i = 0; i < 24; i++) {
    const hour = (h.from + i) % 24;
    slots.push({ hour, dows: h.weekdaysOnly ? WEEKDAYS : EVERY_DAY });
    if (hour === h.to) break;
  }
  return { timezone, slots };
}

/** The simple form of a window, "custom" when it is not one (set by hand), null for no limit. */
export function hoursFromWindow(w: HourWindow | null): SimpleHours | "custom" | null {
  if (!w) return null;
  const first = w.slots[0];
  if (!first) return "custom";
  const h: SimpleHours = { from: first.hour, to: w.slots[w.slots.length - 1]!.hour, weekdaysOnly: first.dows.length === 5 };
  return JSON.stringify(windowFromHours(h, w.timezone).slots) === JSON.stringify(w.slots) ? h : "custom";
}
