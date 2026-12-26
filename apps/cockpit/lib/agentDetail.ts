/**
 * Agent detail view helpers (T#######). Pure, dependency-free functions so the
 * summary route, the agent drawer, global search and the Organization
 * directory read an agent runtime the same way — and so `node --test` can
 * exercise them without the Next.js `@/` alias.
 *
 * The agent view replaces the detail the old top-right Agents dropdown showed
 * (T####### removes the dropdown in the new UI). Its "Related" section is the
 * phase-1 reference for the standard related-records pattern proposed in
 * T#######: grouped lists, a count per group, a deep link per row.
 */

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

/** Human labels for `ops.agent_runtimes.runtime`. Mirrors AGENT_RUNTIME_OPTIONS
 * in lib/cbmain.ts (kept local so this file stays import-free). Unknown values
 * fall through verbatim rather than being hidden. */
const RUNTIME_LABELS: Record<string, string> = {
  cursor_automation: "Cursor Automation (webhook)",
  claude_ccr: "Claude CCR",
  claude_ccma: "Claude CCMA (later)",
  cursor_cloud: "Cursor Cloud (in-app)",
  grok_bot: "Grok Bots (webhook)",
};

export function runtimeTypeLabel(runtime: string | null | undefined): string {
  if (!runtime) return "unknown";
  return RUNTIME_LABELS[runtime] ?? runtime;
}

/** Host only — the endpoint path can carry a routine id; never show it whole. */
export function endpointHost(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith("cursor-cloud://")) return "cursor-cloud (in-app)";
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}

export type RuntimeLite = {
  id: string;
  name: string;
  runtime: string;
  enabled: boolean;
};

/** Case-insensitive name / type match for global search and the directory
 * filter. Enabled runtimes first, then by name. */
export function matchRuntimes<T extends RuntimeLite>(q: string, rows: T[]): T[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [];
  return rows
    .filter((r) => {
      const hay = `${r.name} ${r.runtime} ${runtimeTypeLabel(r.runtime)}`.toLowerCase();
      return hay.includes(needle);
    })
    .sort(sortRuntimes);
}

export function sortRuntimes(a: RuntimeLite, b: RuntimeLite): number {
  if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
  return a.name.localeCompare(b.name);
}

/** One wake from `ops_dispatch_sessions_recent`. */
export type DispatchRow = {
  tick_at: string | null;
  runtime_id: string | null;
  session_url: string | null;
  http_status: number | null;
  dispatch_ok: boolean | null;
  fetch_error: string | null;
};

export type DerivedHealth = {
  source: "derived";
  since_hours: number;
  total: number;
  ok: number;
  failed: number;
  auth_failures: number;
  last_ok_at: string | null;
  last_failure_at: string | null;
  last_failure: string | null;
  /** ok | failing | auth_failing | no_recent_dispatch */
  verdict: "ok" | "failing" | "auth_failing" | "no_recent_dispatch";
};

function failed(r: DispatchRow): boolean {
  return r.dispatch_ok === false || !r.session_url;
}

/**
 * Dispatch health from the wake ledger the agent page already reads — the
 * same signal `dispatch_health` / `runtime_token_health` compute in SQL (both
 * are service_role-only), used when those are unavailable to this session.
 * The verdict looks at the most recent wake: an auth failure (401/403) there
 * means the routine token is revoked or expired.
 */
export function deriveDispatchHealth(
  rows: DispatchRow[],
  runtimeId: string,
  sinceHours = 24,
  now: number = Date.now(),
): DerivedHealth {
  const cutoff = now - sinceHours * 3_600_000;
  const mine = rows
    .filter((r) => r.runtime_id === runtimeId && r.tick_at)
    .filter((r) => new Date(r.tick_at as string).getTime() >= cutoff)
    .sort(
      (a, b) =>
        new Date(b.tick_at as string).getTime() -
        new Date(a.tick_at as string).getTime(),
    );
  let ok = 0;
  let bad = 0;
  let auth = 0;
  let lastOk: string | null = null;
  let lastFail: DispatchRow | null = null;
  for (const r of mine) {
    if (failed(r)) {
      bad++;
      if (r.http_status === 401 || r.http_status === 403) auth++;
      if (!lastFail) lastFail = r;
    } else {
      ok++;
      if (!lastOk) lastOk = r.tick_at;
    }
  }
  const latest = mine[0];
  let verdict: DerivedHealth["verdict"] = "ok";
  if (!latest) verdict = "no_recent_dispatch";
  else if (failed(latest)) {
    verdict =
      latest.http_status === 401 || latest.http_status === 403
        ? "auth_failing"
        : "failing";
  }
  return {
    source: "derived",
    since_hours: sinceHours,
    total: mine.length,
    ok,
    failed: bad,
    auth_failures: auth,
    last_ok_at: lastOk,
    last_failure_at: lastFail?.tick_at ?? null,
    last_failure: lastFail
      ? lastFail.fetch_error ??
        (lastFail.http_status ? `http ${lastFail.http_status}` : "wake failed")
      : null,
    verdict,
  };
}

/** Routines (plane A) this runtime serves, as primary or alternate. */
export type RoutineLite = {
  name: string;
  enabled: boolean;
  schedule_cron: string | null;
  trigger_mode: string | null;
  primary_runtime_id: string | null;
  alt_runtime_id: string | null;
  project_id: string | null;
  project_name: string | null;
  last_run_status: string | null;
  last_run_at: string | null;
};

export function routinesForRuntime<T extends RoutineLite>(
  routines: T[],
  runtimeId: string,
): Array<T & { role: "primary" | "alternate" }> {
  const out: Array<T & { role: "primary" | "alternate" }> = [];
  for (const r of routines) {
    if (r.primary_runtime_id === runtimeId) out.push({ ...r, role: "primary" });
    else if (r.alt_runtime_id === runtimeId) out.push({ ...r, role: "alternate" });
  }
  return out.sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/** Work items this runtime claimed. `claimed_by` holds the runtime uuid since
 * T#######; older rows carry a free-text agent id and are matched only when
 * it equals the runtime id. Newest first, capped. */
export type WorkItemLite = {
  id: string;
  short_id: string | null;
  kind: string;
  status: string;
  claimed_by: string | null;
  session_url: string | null;
  branch: string | null;
  source_kind: string | null;
  source_ref: string | null;
  created_at: string | null;
  updated_at: string | null;
};

export function workItemsForRuntime<T extends WorkItemLite>(
  items: T[],
  runtimeId: string,
  limit = 15,
): T[] {
  return items
    .filter((w) => w.claimed_by === runtimeId)
    .sort((a, b) => {
      const av = new Date(a.updated_at ?? a.created_at ?? 0).getTime();
      const bv = new Date(b.updated_at ?? b.created_at ?? 0).getTime();
      return bv - av;
    })
    .slice(0, limit);
}

/** Display text for a health verdict. */
export function healthLabel(verdict: string | null | undefined): string {
  switch (verdict) {
    case "ok":
      return "healthy";
    case "auth_failing":
      return "token failing (401/403)";
    case "no_secret":
      return "no token stored";
    case "failing":
    case "failing_other":
      return "dispatch failing";
    case "no_recent_dispatch":
      return "no recent dispatch";
    default:
      return verdict || "unknown";
  }
}

export function healthChipClass(verdict: string | null | undefined): string {
  if (verdict === "ok") return "chip-ok";
  if (verdict === "no_recent_dispatch" || !verdict) return "chip-off";
  return "chip-crit";
}
