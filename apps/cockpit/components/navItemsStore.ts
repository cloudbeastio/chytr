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
