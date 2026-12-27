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

/** Most recent first; re-visiting moves an item to the top. The label passed
 * at open time is often a placeholder ("Task 09b56a7e") until the drawer
 * learns the record's name, so it must not overwrite a name learnt on an
 * earlier visit (T#######). T#######: only a REAL prior name is kept — a
 * placeholder saved by a slow first visit is replaced by whatever this visit
 * passes, so it no longer sticks forever. */
export function pushRecent(recents: NavLink[], link: NavLink): NavLink[] {
  if (!isInAppHref(link.href)) return recents;
  const prior = recents.find((r) => r.href === link.href);
  const keepPrior = prior && !isPlaceholderNavLabel(prior.label, prior.href);
  return sanitizeLinks(
    [keepPrior ? { ...link, label: prior.label } : link, ...recents.filter((r) => r.href !== link.href)],
    MAX_RECENTS,
  );
}

/** Update the label of an existing recent (the drawer learns the record's
 * name after it loads). No-op when the href isn't there, and (T#######) when
 * the new label is itself a placeholder or an id: a placeholder never
 * replaces a real name. */
export function relabelRecent(
  recents: NavLink[],
  href: string,
  label: string,
): NavLink[] {
  if (isPlaceholderNavLabel(label, href)) return recents;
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

/** Relabel every history row for one href (drawer learns the record name).
 * Placeholder / id labels are refused, as in relabelRecent. */
export function relabelHistory(
  history: NavHistoryEntry[],
  href: string,
  label: string,
): NavHistoryEntry[] {
  if (isPlaceholderNavLabel(label, href)) return history;
  const l = cleanLabel(label, href);
  let changed = false;
  const next = history.map((e) => {
    if (e.href !== href || e.label === l) return e;
    changed = true;
    return { ...e, label: l };
  });
  return changed ? next : history;
}

/** Relabel one pin (same refusal rule). Returns the same array when nothing
 * changed, so callers can skip the user_metadata write. */
export function relabelPins(pins: NavLink[], href: string, label: string): NavLink[] {
  return relabelRecent(pins, href, label);
}

// ---------------------------------------------------------------------------
// T####### — no record ids in Pinned / Recent / History
// ---------------------------------------------------------------------------

const UUID_ANY_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** "Task 6d9cc61a", "Project 1d1c4128", "Marketing asset 0a1b2c3d" — the
 * open-time placeholder EntityDrawer used to save. */
const NOUN_PLUS_HEX_RE = /^[A-Za-z][A-Za-z ]* [0-9a-f]{8}$/;
/** Bare nouns saved while the name was still unknown. */
const BARE_NOUNS = new Set(["task", "project", "approval", "record", "page", "desk"]);

/**
 * True when a saved label carries no real name: empty, the href itself, any
 * uuid, a bare 8-hex id, "<Noun> <8 hex>", "<Noun> · <8 hex>" or a bare noun
 * such as "Task". Such a label is repaired from the record (navItemsStore) and
 * never drawn as-is (displayNavLabel).
 */
export function isPlaceholderNavLabel(label: unknown, href?: string): boolean {
  const s = typeof label === "string" ? label.replace(/\s+/g, " ").trim() : "";
  if (!s) return true;
  if (href && s === href) return true;
  if (UUID_ANY_RE.test(s)) return true;
  if (/^[0-9a-f]{8}$/i.test(s)) return true;
  if (NOUN_PLUS_HEX_RE.test(s)) return true;
  if (/^[A-Za-z][A-Za-z ]* · [0-9a-f]{8,16}$/.test(s)) return true;
  if (BARE_NOUNS.has(s.toLowerCase())) return true;
  const rec = href ? navLinkRecord(href) : null;
  if (rec) {
    // A record link saved with its page's label ("Desks" for /desks/<id>,
    // "Approvals" for /approvals?approval=<id>) still lacks the record's name.
    const low = s.toLowerCase();
    const noun = tableNoun(rec.table).toLowerCase();
    if (low === noun || low === `${noun}s` || (rec.table === "projects" && (low === "desks" || low === "desk"))) {
      return true;
    }
  }
  return false;
}

/** The record a Pinned / Recent href opens, when it opens one:
 *  `?open=<table>:<uuid>`, the legacy `?open=<uuid>` (a task),
 *  `/approvals?approval=<uuid>` and `/desks/<uuid>` (a project). */
export function navLinkRecord(href: string): { table: string; id: string } | null {
  if (!isInAppHref(href)) return null;
  const q = href.indexOf("?");
  const path = q === -1 ? href : href.slice(0, q);
  const sp = new URLSearchParams(q === -1 ? "" : href.slice(q + 1));
  const open = sp.get("open");
  if (open) {
    const m = /^([a-z][a-z_]*):(.+)$/i.exec(open);
    if (m && UUID_EXACT_RE.test(m[2])) return { table: m[1], id: m[2] };
    if (UUID_EXACT_RE.test(open)) return { table: "tasks", id: open };
  }
  const approval = sp.get("approval");
  if (path === "/approvals" && approval && UUID_EXACT_RE.test(approval)) {
    return { table: "approvals", id: approval };
  }
  const desk = /^\/desks\/([^/]+)\/?$/.exec(path);
  if (desk && UUID_EXACT_RE.test(desk[1])) return { table: "projects", id: desk[1] };
  return null;
}

/** What Pinned / Recent / History draw: the saved label, or — when it is a
 * placeholder — the record's noun ("Task", "Project", "Approval"). Never an id. */
export function displayNavLabel(link: NavLink): string {
  if (!isPlaceholderNavLabel(link.label, link.href)) return link.label;
  const rec = navLinkRecord(link.href);
  if (rec) return tableNoun(rec.table);
  const s = (link.label || "").trim();
  // A page label that merely looks like an id: drop the id part.
  if (!s || s === link.href || UUID_ANY_RE.test(s) || /^[0-9a-f]{8}$/i.test(s)) return "Page";
  return s.replace(/ ·? ?[0-9a-f]{8,16}$/i, "") || "Page";
}

/** Label for a task in Recent / Pinned: "T####### Home fixes: …" (number,
 * space, title). Empty when neither is known. */
export function taskNavLabel(shortId: string | null | undefined, title: string | null | undefined): string {
  return [shortId, title]
    .map((v) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : ""))
    .filter(Boolean)
    .join(" ");
}

/** Where "Cockpit" in the top left goes: Home in the New UI, /tasks otherwise.
 * One rule for the desktop and the mobile brand link. */
export function brandHref(newUi: boolean): string {
  return newUi ? "/home" : "/tasks";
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
