"use client";

/**
 * Client store for the New UI sidebar's Pinned and Recent lists (T#######
 * follow-up). One module-level store so the sidebar (AppShell) and the
 * record drawer (EntityDrawer, a sibling of the shell) share one copy.
 *
 * AppShell seeds it once per load with the user's id, their saved pins
 * (from user_metadata, read on the server) and whether the New UI is on.
 * Rules and storage choices live in lib/navPrefs.ts.
 */

import { useSyncExternalStore } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  PINS_USER_PREF_KEY,
  historyStorageKey,
  isPinned,
  isPlaceholderNavLabel,
  navLinkRecord,
  relabelPins,
  taskNavLabel,
  pushHistory,
  pushRecent,
  recentsStorageKey,
  relabelHistory,
  relabelRecent,
  sanitizeHistory,
  sanitizeLinks,
  sanitizePins,
  togglePin,
  MAX_RECENTS,
  RAIL_COLLAPSED_KEY,
  type NavHistoryEntry,
  type NavLink,
} from "@/lib/navPrefs";

type State = {
  enabled: boolean;
  userId: string | null;
  pins: NavLink[];
  recents: NavLink[];
  history: NavHistoryEntry[];
};

let state: State = { enabled: false, userId: null, pins: [], recents: [], history: [] };
const listeners = new Set<() => void>();
const SERVER_STATE: State = state;

function set(next: Partial<State>) {
  state = { ...state, ...next };
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

function readRecents(userId: string): NavLink[] {
  try {
    const raw = localStorage.getItem(recentsStorageKey(userId));
    return raw ? sanitizeLinks(JSON.parse(raw), MAX_RECENTS) : [];
  } catch {
    return [];
  }
}

function writeRecents(userId: string, recents: NavLink[]) {
  try {
    localStorage.setItem(recentsStorageKey(userId), JSON.stringify(recents));
  } catch {
    /* quota / private mode: recents are a convenience, never an error */
  }
}

function readHistory(userId: string): NavHistoryEntry[] {
  try {
    const raw = localStorage.getItem(historyStorageKey(userId));
    return raw ? sanitizeHistory(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

function writeHistory(userId: string, history: NavHistoryEntry[]) {
  try {
    localStorage.setItem(historyStorageKey(userId), JSON.stringify(history));
  } catch {
    /* quota / private mode */
  }
}

/** Called by AppShell on mount and whenever its inputs change. */
export function seedNavItems(input: {
  enabled: boolean;
  userId: string | null;
  pins: unknown;
}) {
  const sameUser = input.userId === state.userId;
  set({
    enabled: input.enabled,
    userId: input.userId,
    pins: sanitizePins(input.pins),
    recents: sameUser
      ? state.recents
      : input.userId
        ? readRecents(input.userId)
        : [],
    history: sameUser
      ? state.history
      : input.userId
        ? readHistory(input.userId)
        : [],
  });
  // T#######: Home, History and the sidebar all seed the store, so every
  // place that draws Pinned / Recent repairs id labels it would show.
  if (typeof window !== "undefined") void repairNavLabels();
}

// ---- T#######: repair saved placeholder / id labels ------------------------

/** Tables whose name the repair can read, and how to label a row. */
const NAME_LOOKUPS: Record<
  string,
  { select: string; label: (r: Record<string, unknown>) => string }
> = {
  tasks: {
    select: "id,short_id,title",
    label: (r) => taskNavLabel(r.short_id as string, r.title as string),
  },
  projects: { select: "id,name", label: (r) => String(r.name ?? "") },
  approvals: { select: "id,title", label: (r) => String(r.title ?? "") },
  briefs: { select: "id,title", label: (r) => String(r.title ?? "") },
  accounts: { select: "id,name", label: (r) => String(r.name ?? "") },
  contacts: { select: "id,full_name", label: (r) => String(r.full_name ?? "") },
  deals: { select: "id,name", label: (r) => String(r.name ?? "") },
  campaigns: { select: "id,name", label: (r) => String(r.name ?? "") },
};

/** hrefs already looked up this page load (found or not): never asked twice. */
const repairTried = new Set<string>();
let repairRunning = false;

/**
 * Entries saved with a placeholder or an id as their label ("Task 6d9cc61a",
 * a bare approval uuid) are relabelled from the record itself, read with the
 * user's own session (RLS applies). Recents and History are rewritten in
 * localStorage; pins in user_metadata. A record the user cannot read keeps
 * its label in storage and is drawn as its noun (displayNavLabel), never as an
 * id. Fire-and-forget: errors are swallowed, it is a convenience.
 */
export async function repairNavLabels(): Promise<void> {
  if (repairRunning || !state.enabled || !state.userId) return;
  const byTable = new Map<string, Map<string, string[]>>();
  const all = [...state.pins, ...state.recents, ...state.history];
  for (const link of all) {
    if (repairTried.has(link.href) || !isPlaceholderNavLabel(link.label, link.href)) continue;
    const rec = navLinkRecord(link.href);
    repairTried.add(link.href);
    if (!rec || !NAME_LOOKUPS[rec.table]) continue;
    const ids = byTable.get(rec.table) ?? new Map<string, string[]>();
    ids.set(rec.id, [...(ids.get(rec.id) ?? []), link.href]);
    byTable.set(rec.table, ids);
  }
  if (byTable.size === 0) return;
  repairRunning = true;
  try {
    const sb = createClient();
    const found: Array<{ href: string; label: string }> = [];
    for (const [table, ids] of byTable) {
      const spec = NAME_LOOKUPS[table];
      try {
        const { data } = await sb.from(table).select(spec.select).in("id", [...ids.keys()]);
        for (const row of (data ?? []) as unknown as Record<string, unknown>[]) {
          const label = spec.label(row).replace(/\s+/g, " ").trim();
          const hrefs = ids.get(String(row.id)) ?? [];
          for (const href of hrefs) {
            if (label && !isPlaceholderNavLabel(label, href)) found.push({ href, label });
          }
        }
      } catch {
        /* unreadable table: leave those labels to displayNavLabel */
      }
    }
    if (found.length === 0) return;
    let pins = state.pins;
    for (const { href, label } of found) {
      relabelRecentItem(href, label);
      pins = relabelPins(pins, href, label);
    }
    if (pins !== state.pins) {
      const before = state.pins;
      set({ pins });
      try {
        const { error } = await sb.auth.updateUser({ data: { [PINS_USER_PREF_KEY]: pins } });
        if (error) set({ pins: before });
      } catch {
        set({ pins: before });
      }
    }
  } finally {
    repairRunning = false;
  }
}

/** Relabel a pin once its record's name is known (e.g. the drawer loaded it). */
export function relabelPinnedItem(href: string, label: string) {
  // Only a pin still carrying a placeholder is rewritten, so opening a pinned
  // record does not write user_metadata every time.
  const pin = state.pins.find((p) => p.href === href);
  if (!pin || !isPlaceholderNavLabel(pin.label, pin.href)) return;
  const next = relabelPins(state.pins, href, label);
  if (next === state.pins) return;
  set({ pins: next });
  void (async () => {
    try {
      await createClient().auth.updateUser({ data: { [PINS_USER_PREF_KEY]: next } });
    } catch {
      /* best effort: the repair pass retries on the next load */
    }
  })();
}

export function useNavItems(): State {
  return useSyncExternalStore(subscribe, () => state, () => SERVER_STATE);
}

/** Log a page or record visit to Recents (deduped) and full History. */
export function recordNavVisit(link: NavLink, atIso?: string) {
  if (!state.enabled || !state.userId) return;
  const at = atIso ?? new Date().toISOString();
  let recents = state.recents;
  const nextRecents = pushRecent(recents, link);
  const history = pushHistory(state.history, link, at);
  const recentsChanged = nextRecents !== recents;
  const historyChanged = history !== state.history;
  if (!recentsChanged && !historyChanged) return;
  set({
    recents: recentsChanged ? nextRecents : recents,
    history: historyChanged ? history : state.history,
  });
  if (recentsChanged) writeRecents(state.userId, nextRecents);
  if (historyChanged) writeHistory(state.userId, history);
}

export function recordRecent(link: NavLink) {
  recordNavVisit(link);
}

export function relabelRecentItem(href: string, label: string) {
  if (!state.enabled || !state.userId) return;
  const recents = relabelRecent(state.recents, href, label);
  const history = relabelHistory(state.history, href, label);
  const recentsChanged = recents !== state.recents;
  const historyChanged = history !== state.history;
  if (!recentsChanged && !historyChanged) return;
  set({
    recents: recentsChanged ? recents : state.recents,
    history: historyChanged ? history : state.history,
  });
  if (recentsChanged) writeRecents(state.userId, recents);
  if (historyChanged) writeHistory(state.userId, history);
}

export function removeRecent(href: string) {
  if (!state.userId) return;
  const recents = state.recents.filter((r) => r.href !== href);
  set({ recents });
  writeRecents(state.userId, recents);
}

export function linkIsPinned(href: string): boolean {
  return isPinned(state.pins, href);
}

/**
 * Pin or unpin, optimistically. Saved to the user's own user_metadata so the
 * list follows them to another device; on a failed save the list snaps back.
 */
export async function togglePinned(link: NavLink): Promise<void> {
  const before = state.pins;
  const next = togglePin(before, link);
  set({ pins: next });
  try {
    const sb = createClient();
    const { error } = await sb.auth.updateUser({
      data: { [PINS_USER_PREF_KEY]: next },
    });
    if (error) set({ pins: before });
  } catch {
    set({ pins: before });
  }
}

// ---- collapsed rail (this browser only) -----------------------------------

const railListeners = new Set<() => void>();

function readRailCollapsed(): boolean {
  try {
    return localStorage.getItem(RAIL_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

function subscribeRail(l: () => void) {
  railListeners.add(l);
  window.addEventListener("storage", l);
  return () => {
    railListeners.delete(l);
    window.removeEventListener("storage", l);
  };
}

/** Collapsed rail state; false on the server and until hydrated. */
export function useRailCollapsed(): boolean {
  return useSyncExternalStore(subscribeRail, readRailCollapsed, () => false);
}

export function setRailCollapsed(collapsed: boolean) {
  try {
    localStorage.setItem(RAIL_COLLAPSED_KEY, collapsed ? "1" : "0");
  } catch {
    /* private mode: the toggle just won't stick */
  }
  for (const l of railListeners) l();
}
