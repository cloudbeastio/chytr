/**
 * Due dates on the task tools. A plain date means the end of that day (23:59:59)
 * in the database's time zone: public.cockpit_time_zone(), the same zone the
 * Upcoming view and Home read (T#######). No imports: tests load this file directly.
 */
export const DEFAULT_TIME_ZONE = "America/Los_Angeles";

const BAD_DATE = "due_date must be YYYY-MM-DD or an ISO-8601 timestamp";

export function isBareDate(v: unknown): boolean {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v.trim());
}

/** Zone offset (ms) at an instant: local wall time read as UTC, minus the instant. */
function zoneOffset(timeZone: string, instant: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instant));
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second")) - instant;
}

/** null/empty clears it; undefined = not supplied; otherwise a plain date or any ISO-8601. */
export function parseDueDate(
  v: unknown,
  timeZone: string = DEFAULT_TIME_ZONE,
): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  const raw = String(v).trim();
  if (!raw) return null;
  if (isBareDate(raw)) {
    const [y, m, d] = raw.split("-").map(Number);
    const local = Date.UTC(y, m - 1, d, 23, 59, 59);
    if (new Date(local).toISOString().slice(0, 10) !== raw) throw new Error(BAD_DATE);
    // Second pass: the offset can differ between the guess and the real instant (DST).
    const guess = local - zoneOffset(timeZone, local);
    return new Date(local - zoneOffset(timeZone, guess)).toISOString();
  }
  const dt = new Date(raw);
  if (Number.isNaN(dt.getTime())) throw new Error(BAD_DATE);
  return dt.toISOString();
}

type RpcClient = {
  rpc: (fn: string) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

/** parseDueDate in the database's zone. Only a plain date needs the lookup. */
export async function dueDateArg(sb: RpcClient, v: unknown): Promise<string | null | undefined> {
  if (!isBareDate(v)) return parseDueDate(v);
  const { data, error } = await sb.rpc("cockpit_time_zone");
  // Saving the wrong day silently is worse than a failed call.
  if (error || typeof data !== "string" || !data) {
    throw new Error(`could not read the time zone for due_date: ${error?.message ?? "empty answer"}`);
  }
  return parseDueDate(v, data);
}
