/**
 * New UI sidebar preferences (T####### follow-up, the operator 2026-12-17):
 * pinned items, recent items, the light/dark theme and the collapsed rail.
 *
 * Pure helpers only, so the rules are unit-testable without a browser.
 *
 * Where each one is stored:
 * - theme and pins: the user's own auth user_metadata (follows the user
 *   across devices; written with sb.auth.updateUser, like the New UI toggle).
 *   user_metadata is user-writable, so these are UI preferences only and are
 *   never used for authorization.
 * - recents and the collapsed rail: localStorage on this browser. Recents
 *   change on every page view, and writing them to user_metadata would
 *   rewrite the session token each time.
 */

export const THEME_USER_PREF_KEY = "cockpit_theme";
export const PINS_USER_PREF_KEY = "cockpit_pins";

export type CockpitTheme = "dark" | "light";

/** Black ("dark") is the default; anything unrecognised falls back to it. */
export function resolveTheme(v: unknown): CockpitTheme {
  return v === "light" ? "light" : "dark";
}

/** One sidebar link: a page, or a record opened in the drawer (?open=…). */
export type NavLink = { href: string; label: string };

export const MAX_PINS = 12;
export const MAX_RECENTS = 8;
/** Full click/view log (localStorage); recents stay a short deduped slice. */
export const MAX_HISTORY = 500;
const MAX_LABEL = 80;

/** One viewed or opened in-app destination (newest-first in storage). */
export type NavHistoryEntry = NavLink & { at: string };

/** In-app links only: a single leading "/" (no protocol-relative "//"). */
export function isInAppHref(href: unknown): href is string {
  return (
    typeof href === "string" &&
    href.startsWith("/") &&
    !href.startsWith("//") &&
    href.length <= 500
  );
}

function cleanLabel(label: unknown, href: string): string {
  const s = typeof label === "string" ? label.replace(/\s+/g, " ").trim() : "";
  return (s || href).slice(0, MAX_LABEL);
}

/** Coerce stored data into a valid, de-duplicated, capped list. */
export function sanitizeLinks(v: unknown, max: number): NavLink[] {
  if (!Array.isArray(v)) return [];
  const out: NavLink[] = [];
  const seen = new Set<string>();
  for (const item of v) {
    if (!item || typeof item !== "object") continue;
    const href = (item as { href?: unknown }).href;
    if (!isInAppHref(href) || seen.has(href)) continue;
    seen.add(href);
    out.push({ href, label: cleanLabel((item as { label?: unknown }).label, href) });
    if (out.length >= max) break;
  }
  return out;
}

export function sanitizePins(v: unknown): NavLink[] {
  return sanitizeLinks(v, MAX_PINS);
}

export function isPinned(pins: NavLink[], href: string): boolean {
  return pins.some((p) => p.href === href);
}

/** Pin adds to the end (keeps the order the user built); unpin removes. */
export function togglePin(pins: NavLink[], link: NavLink): NavLink[] {
  if (isPinned(pins, link.href)) return pins.filter((p) => p.href !== link.href);
  return sanitizePins([...pins, link]);
}

/** Most recent first; re-visiting moves an item to the top. A re-visit keeps
 * the label the item already has: the label passed at open time is a
 * placeholder ("Task 09b56a7e") until the drawer learns the record's name,
 * and must not overwrite a name learnt on an earlier visit (T#######). */
export function pushRecent(recents: NavLink[], link: NavLink): NavLink[] {
  if (!isInAppHref(link.href)) return recents;
  const prior = recents.find((r) => r.href === link.href);
  return sanitizeLinks(
    [prior ? { ...link, label: prior.label } : link, ...recents.filter((r) => r.href !== link.href)],
    MAX_RECENTS,
  );
}

/** Update the label of an existing recent (the drawer learns the record's
 * name after it loads). No-op when the href isn't there. */
export function relabelRecent(
  recents: NavLink[],
  href: string,
  label: string,
): NavLink[] {
  let changed = false;
  const next = recents.map((r) => {
    if (r.href !== href) return r;
    const l = cleanLabel(label, href);
    if (l === r.label) return r;
    changed = true;
    return { ...r, label: l };
  });
  return changed ? next : recents;
}

/** Relabel every history row for one href (drawer learns the record name). */
export function relabelHistory(
  history: NavHistoryEntry[],
  href: string,
  label: string,
): NavHistoryEntry[] {
  const l = cleanLabel(label, href);
  let changed = false;
  const next = history.map((e) => {
    if (e.href !== href || e.label === l) return e;
    changed = true;
    return { ...e, label: l };
  });
  return changed ? next : history;
}

/** Strip the drawer param, so a page's recent entry is the page itself. */
export function pageHref(pathname: string, search: string): string {
  const params = new URLSearchParams(search);
  params.delete("open");
  params.delete("item");
  const q = params.toString();
  return q ? `${pathname}?${q}` : pathname;
}

/** Link to a record opened in the drawer, on the page it was opened from.
 * `openParam` is the deep-link value (`<table>:<id>`, lib/deepLink.ts). */
export function recordHref(pathname: string, openParam: string): string {
  const params = new URLSearchParams();
  params.set("open", openParam);
  return `${pathname}?${params.toString()}`;
}

/** The /tasks deep link for one task: `/tasks?open=tasks:<id>`, the same
 * href EntityDrawer records for a task, so a task pinned from either drawer
 * is one entry and EntityDrawerProvider opens it from the sidebar. */
export function taskPinHref(taskId: string): string {
  return recordHref("/tasks", `tasks:${taskId}`);
}

/** True when `href` points at `pathname` and opens a drawer record
 * (`?open=` / `?item=`): following it must open the drawer in place. */
export function isSamePageRecordHref(href: string, pathname: string): boolean {
  if (!isInAppHref(href)) return false;
  const q = href.indexOf("?");
  const path = q === -1 ? href : href.slice(0, q);
  if (path !== pathname || q === -1) return false;
  const sp = new URLSearchParams(href.slice(q + 1));
  return sp.has("open") || sp.has("item");
}

/** "marketing_assets" → "Marketing asset" — a placeholder label until the
 * drawer has the record's name. */
export function tableNoun(table: string): string {
  const words = table.replace(/_/g, " ").trim();
  const singular = words.endsWith("ies")
    ? `${words.slice(0, -3)}y`
    : words.endsWith("s")
      ? words.slice(0, -1)
      : words;
  return singular ? singular.charAt(0).toUpperCase() + singular.slice(1) : "Record";
}

export function recentsStorageKey(userId: string): string {
  return `cockpit.recents.${userId}`;
}

export function historyStorageKey(userId: string): string {
  return `cockpit.nav_history.${userId}`;
}

/** Deep link to one approval in the inbox deck. */
export function approvalViewHref(approvalId: string): string {
  return `/approvals?approval=${encodeURIComponent(approvalId)}`;
}

/** Append one visit; every open is kept (no href de-dupe). */
export function pushHistory(history: NavHistoryEntry[], link: NavLink, atIso: string): NavHistoryEntry[] {
  if (!isInAppHref(link.href)) return history;
  const at = typeof atIso === "string" && atIso.length >= 10 ? atIso : new Date().toISOString();
  const entry: NavHistoryEntry = {
    href: link.href,
    label: cleanLabel(link.label, link.href),
    at,
  };
  return [entry, ...history].slice(0, MAX_HISTORY);
}

export function sanitizeHistory(v: unknown): NavHistoryEntry[] {
  if (!Array.isArray(v)) return [];
  const out: NavHistoryEntry[] = [];
  for (const item of v) {
    if (!item || typeof item !== "object") continue;
    const href = (item as { href?: unknown }).href;
    if (!isInAppHref(href)) continue;
    const at = (item as { at?: unknown }).at;
    if (typeof at !== "string" || at.length < 10) continue;
    out.push({
      href,
      label: cleanLabel((item as { label?: unknown }).label, href),
      at,
    });
    if (out.length >= MAX_HISTORY) break;
  }
  return out;
}

export const RAIL_COLLAPSED_KEY = "cockpit.rail.collapsed";
