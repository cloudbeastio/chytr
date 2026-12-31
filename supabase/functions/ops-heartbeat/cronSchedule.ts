/**
 * Pure cron/tick-schedule helpers for ops-heartbeat.
 *
 * Two clocks, two jobs — do not conflate them:
 *   - `HourWindow` / `windowOpen` — the hours in which the schedule may run, a setting.
 *     Ours is Pacific business hours (the operator, 2026-07-12: work runs during business hours or
 *     first thing in the morning, never overnight). A new install has no limit.
 *   - `wallClockUTC` / `cronDueNow` — per-job `schedule_cron` due-checks.
 *     `ops.job_definitions.schedule_cron` values are AUTHORED IN UTC (same contract
 *     `public.ops_occurrence_slot` normalizes against — see
 *     supabase/migrations/(earlier migration), "UTC-normalized").
 *     `cronDueNow` must evaluate in UTC to match that contract and the woken CCR
 *     `/heartbeat` session's authoritative due-check (`(internal agent config)`).
 *
 * Kept import-free and side-effect-free (no Deno/Supabase runtime, no `Deno.serve`)
 * so it can be reasoned about, diffed, and unit-tested under plain Node — same
 * convention as supabase/functions/ops-dispatch/wakeText.ts.
 */

/**
 * Hours in which the schedule may run, from app_settings `agent_schedule.window`
 * (`{"timezone":"…","slots":[{"hour":4,"dows":[1,2,3,4,5]}, …]}`, dow 0 = Sunday). No setting
 * means no limit; a new self-hosted install ships without one. Our own value (weekdays 4 AM to
 * 8 PM Pacific, weekends 8, 12 and 4) is seeded by (earlier migration) and
 * was a constant here before; the reasons behind its hours are in the heartbeat-schedule skill.
 * The window and the crons are separate clocks: crons are read in `agent_schedule.timezone`,
 * which is UTC on our own database.
 */
export type TickSlot = { hour: number; dows: number[] };
export type HourWindow = { timezone: string; slots: TickSlot[] };

export type WallClock = { year: number; month: number; day: number; hour: number; minute: number; dow: number };

const zoneFormats = new Map<string, Intl.DateTimeFormat>();

/** Wall clock of an IANA zone. Throws RangeError for an unknown zone. */
export function zonedParts(at: Date, timeZone: string): WallClock {
  let fmt = zoneFormats.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone, year: "numeric", month: "numeric", day: "numeric",
      hour: "numeric", minute: "numeric", hourCycle: "h23",
    });
    zoneFormats.set(timeZone, fmt);
  }
  const p = Object.fromEntries(fmt.formatToParts(at).map((x) => [x.type, Number(x.value)]));
  const { year, month, day, hour, minute } = p as unknown as WallClock;
  return { year, month, day, hour, minute, dow: new Date(Date.UTC(year, month - 1, day)).getUTCDay() };
}

/** Null for no setting. A setting that cannot be read is an error: it must not become "no limit". */
export function parseWindow(raw: string | null | undefined): HourWindow | null {
  if (!raw || !raw.trim()) return null;
  try {
    const w = JSON.parse(raw) as HourWindow;
    zonedParts(new Date(0), w.timezone);
    const int = (n: unknown, max: number) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= max;
    if (
      typeof w.timezone === "string" && Array.isArray(w.slots) && w.slots.length > 0 &&
      w.slots.every((s) => int(s?.hour, 23) && Array.isArray(s.dows) && s.dows.length > 0 && s.dows.every((d) => int(d, 6)))
    ) return { timezone: w.timezone, slots: w.slots };
  } catch { /* below */ }
  throw new Error("agent_schedule.window is not a valid hour window");
}

export function windowOpen(w: HourWindow | null, at = new Date()): boolean {
  if (!w) return true;
  const { hour, dow } = zonedParts(at, w.timezone);
  return w.slots.some((s) => s.hour === hour && s.dows.includes(dow));
}

/** UTC wall clock — `ops.job_definitions.schedule_cron` values are authored in UTC. */
export function wallClockUTC(now = new Date()): { hour: number; dow: number; minute: number } {
  return { hour: now.getUTCHours(), minute: now.getUTCMinutes(), dow: now.getUTCDay() };
}

const MONTH_NAMES: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};
const DOW_NAMES: Record<string, number> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

/**
 * Expand one cron field into the set of values it matches, or `null` when the field
 * is unparseable (an unparseable field never matches — the job is not due).
 * Supports `*`, `n`, `a-b`, `*\/s`, `a-b/s`, `n/s` (n through max, step s), lists of
 * any of those, and 3-letter month/day names. Values outside `[min, max]` are invalid.
 */
export function expandCronField(
  expr: string,
  min: number,
  max: number,
  names: Record<string, number> = {},
): Set<number> | null {
  const toNum = (tok: string): number => {
    const named = names[tok.toLowerCase()];
    if (named !== undefined) return named;
    return /^\d+$/.test(tok) ? Number(tok) : NaN;
  };
  const out = new Set<number>();
  for (const part of expr.split(",")) {
    if (!part) return null;
    const [rangeExpr, stepExpr, ...rest] = part.split("/");
    if (rest.length) return null;
    let step = 1;
    if (stepExpr !== undefined) {
      if (!/^\d+$/.test(stepExpr)) return null;
      step = Number(stepExpr);
      if (step <= 0) return null;
    }
    let lo: number;
    let hi: number;
    if (rangeExpr === "*") {
      lo = min;
      hi = max;
    } else if (rangeExpr.includes("-")) {
      const bounds = rangeExpr.split("-");
      if (bounds.length !== 2) return null;
      lo = toNum(bounds[0]!);
      hi = toNum(bounds[1]!);
    } else {
      lo = toNum(rangeExpr);
      // `n/s` means n through max stepping s; a bare `n` is just n.
      hi = stepExpr !== undefined ? max : lo;
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo < min || hi > max || lo > hi) {
      return null;
    }
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

/**
 * Does `cron` (5-field, UTC-authored) match the exact minute containing `at`?
 *
 * All five fields are honored (T####### — the day-of-month and month fields used to be
 * ignored, so the yearly `0 16 7 1 *` fired every day at 16:00 UTC). Day-of-week is
 * 0–7 with both 0 and 7 meaning Sunday. Standard (Vixie) cron rule for the two day
 * fields: when BOTH day-of-month and day-of-week are restricted (neither starts with
 * `*`), the minute matches if EITHER matches; otherwise both must match.
 */
function cronMatchesMinute(parts: string[], at: Date): boolean {
  const [minExpr, hourExpr, domExpr, monExpr, dowExpr] = parts as [
    string, string, string, string, string,
  ];
  const minutes = expandCronField(minExpr, 0, 59);
  const hours = expandCronField(hourExpr, 0, 23);
  const doms = expandCronField(domExpr, 1, 31);
  const months = expandCronField(monExpr, 1, 12, MONTH_NAMES);
  const dowsRaw = expandCronField(dowExpr, 0, 7, DOW_NAMES);
  if (!minutes || !hours || !doms || !months || !dowsRaw) return false;
  const dows = new Set([...dowsRaw].map((d) => d % 7));

  const { hour, minute, dow } = wallClockUTC(at);
  const dom = at.getUTCDate();
  const month = at.getUTCMonth() + 1;

  if (!minutes.has(minute) || !hours.has(hour) || !months.has(month)) return false;
  const domRestricted = !domExpr.startsWith("*");
  const dowRestricted = !dowExpr.startsWith("*");
  if (domRestricted && dowRestricted) return doms.has(dom) || dows.has(dow);
  return doms.has(dom) && dows.has(dow);
}

/**
 * Is `cron` (a standard 5-field `schedule_cron`, UTC-authored) due at this tick?
 * A missing/blank/unparseable cron is treated as always-due (on-demand jobs).
 *
 * The tick fires hourly at :00 (pg_cron `0 * * * *`), so a cron whose minute is not 0
 * (`30 14 * * 1-5`) can never match the tick's own minute — T#######: the 7:30 PT
 * calendar pre-tag job never fired. A cron is therefore due when it matched ANY minute
 * in the trailing 60-minute window ending at `now` (inclusive); an hourly tick sees each
 * cron minute exactly once, on the first tick at or after its scheduled time.
 */
export function cronDueNow(cron: string | null, now = new Date()): boolean {
  if (!cron || !String(cron).trim()) return true;
  const parts = String(cron).trim().split(/\s+/);
  if (parts.length < 5) return true;
  const nowMin = Math.floor(now.getTime() / 60000) * 60000;
  for (let i = 0; i < 60; i++) {
    if (cronMatchesMinute(parts, new Date(nowMin - i * 60000))) return true;
  }
  return false;
}

const MIN = 60_000;

/** Every instant whose wall clock in `timeZone` is exactly this: none (clocks going forward), one, or two (going back). */
function zonedInstants(y: number, mo: number, d: number, h: number, mi: number, timeZone: string): Date[] {
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const offsetAt = (ms: number) => {
    const p = zonedParts(new Date(ms), timeZone);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(ms / MIN) * MIN;
  };
  const offsets = new Set([offsetAt(wall - 24 * 60 * MIN), offsetAt(wall + 24 * 60 * MIN)]);
  return [...offsets].map((o) => wall - o).filter((ms) => offsetAt(ms) === wall - ms).sort((a, b) => a - b).map((ms) => new Date(ms));
}

/**
 * The first minute after `after` at which `cron` matches the wall clock of `timeZone` inside the
 * allowed hours. Null when the cron cannot be read or nothing matches in four years.
 * Clocks going back: "9:00" runs once, "every hour" runs in both. Clocks going forward: a time
 * that does not exist that day runs as much later as the clocks moved, instead of not at all.
 */
export function nextDue(cron: string, after: Date, timeZone: string, w: HourWindow | null = null): Date | null {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const minutes = expandCronField(f[0]!, 0, 59);
  const hours = expandCronField(f[1]!, 0, 23);
  const doms = expandCronField(f[2]!, 1, 31);
  const months = expandCronField(f[3]!, 1, 12, MONTH_NAMES);
  const dowsRaw = expandCronField(f[4]!, 0, 7, DOW_NAMES);
  if (!minutes || !hours || !doms || !months || !dowsRaw) return null;
  const dows = new Set([...dowsRaw].map((d) => d % 7));
  const eitherDay = !f[2]!.startsWith("*") && !f[4]!.startsWith("*");
  const everyHour = /[*/]/.test(f[1]!);
  const asc = (s: Set<number>) => [...s].sort((a, b) => a - b);

  const start = zonedParts(after, timeZone);
  for (let i = 0; i <= 1500; i++) {
    const day = new Date(Date.UTC(start.year, start.month - 1, start.day + i));
    const [y, mo, d] = [day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate()];
    if (!months.has(mo)) continue;
    const domOk = doms.has(d), dowOk = dows.has(day.getUTCDay());
    if (eitherDay ? !(domOk || dowOk) : !(domOk && dowOk)) continue;
    for (const h of asc(hours)) {
      const found: Date[] = [];
      for (const mi of asc(minutes)) {
        const at = zonedInstants(y, mo, d, h, mi, timeZone);
        if (at.length) found.push(...(everyHour ? at : at.slice(0, 1)));
        else if (!everyHour) {
          // The offset from before the change puts the run as far past the gap as it was into it.
          const before = zonedParts(new Date(Date.UTC(y, mo - 1, d, h, mi) - 24 * 60 * MIN), timeZone);
          const shift = Date.UTC(before.year, before.month - 1, before.day, before.hour, before.minute) -
            (Date.UTC(y, mo - 1, d, h, mi) - 24 * 60 * MIN);
          found.push(new Date(Date.UTC(y, mo - 1, d, h, mi) - shift));
        }
      }
      const hit = found.sort((a, b) => a.getTime() - b.getTime()).find((x) => x > after && windowOpen(w, x));
      if (hit) return hit;
    }
  }
  return null;
}
