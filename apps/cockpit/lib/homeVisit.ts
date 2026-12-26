/**
 * Home visit timestamps in user_metadata — drives home_brief_read p_since.
 * Pure helpers only (no Next/Supabase imports).
 */

export const HOME_VISIT_USER_PREF_KEY = "cockpit_home_visit";
export const HOME_VISIT_SESSION_GAP_MS = 30 * 60 * 1000;
export const HOME_VISIT_MAX_LOOKBACK_MS = 14 * 24 * 60 * 60 * 1000;

export type HomeVisitPref = { current: string; previous: string | null };

function parseIsoTimestamp(s: unknown): string | null {
  if (typeof s !== "string" || s.length === 0) return null;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString();
}

export function parseHomeVisit(raw: unknown): HomeVisitPref | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const current = parseIsoTimestamp(o.current);
  if (!current) return null;
  let previous: string | null = null;
  if (o.previous !== undefined && o.previous !== null) {
    const p = parseIsoTimestamp(o.previous);
    if (!p) return null;
    previous = p;
  }
  return { current, previous };
}

export function resolveHomeBriefSinceFrom(raw: unknown, nowIso: string): string | null {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) return null;
  const visit = parseHomeVisit(raw);
  if (!visit) return null;
  const curMs = Date.parse(visit.current);
  if (!Number.isFinite(curMs) || curMs > nowMs) return null;

  const candidate: string | null =
    nowMs - curMs >= HOME_VISIT_SESSION_GAP_MS ? visit.current : visit.previous;
  if (candidate === null) return null;
  const candMs = Date.parse(candidate);
  if (!Number.isFinite(candMs) || candMs > nowMs) return null;
  if (nowMs - candMs > HOME_VISIT_MAX_LOOKBACK_MS) {
    return new Date(nowMs - HOME_VISIT_MAX_LOOKBACK_MS).toISOString();
  }
  return candidate;
}

export function nextHomeVisit(raw: unknown, nowIso: string): HomeVisitPref | null {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) return null;
  const visit = parseHomeVisit(raw);
  if (!visit) {
    return { current: new Date(nowMs).toISOString(), previous: null };
  }
  const curMs = Date.parse(visit.current);
  if (!Number.isFinite(curMs)) {
    return { current: new Date(nowMs).toISOString(), previous: null };
  }
  if (nowMs - curMs < HOME_VISIT_SESSION_GAP_MS) return null;
  return { current: new Date(nowMs).toISOString(), previous: visit.current };
}