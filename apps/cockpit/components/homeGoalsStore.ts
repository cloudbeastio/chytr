"use client";

/**
 * T####### — client store for the "Add to home" goal list. One module-level
 * store so the /goals board, the metric drawer and the charter drawer share
 * one copy and every toggle updates the others at once.
 *
 * Rules (cap, order, cleanup) live in lib/homeGoals.ts. Saved to the user's
 * own auth user_metadata, like the sidebar pins (components/navItemsStore.ts).
 */

import { useEffect, useSyncExternalStore } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  HOME_GOALS_FULL_MESSAGE,
  HOME_GOALS_USER_PREF_KEY,
  sanitizeHomeGoals,
  toggleHomeGoal,
} from "@/lib/homeGoals";

type State = {
  loaded: boolean;
  goals: string[];
  /** The key whose save is in flight (one at a time). */
  saving: string | null;
  error: string | null;
  /** The metric the error is about (null = loading the list). */
  errorKey: string | null;
};

let state: State = { loaded: false, goals: [], saving: null, error: null, errorKey: null };
const SERVER_STATE: State = state;
const listeners = new Set<() => void>();
let loading: Promise<void> | null = null;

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

/** The saved list as the auth server has it now (not the cached session),
 * so another device's choice isn't overwritten. */
async function readSaved(): Promise<string[]> {
  const sb = createClient();
  const { data, error } = await sb.auth.getUser();
  if (error) throw new Error(error.message);
  const meta = data.user?.user_metadata as Record<string, unknown> | undefined;
  return sanitizeHomeGoals(meta?.[HOME_GOALS_USER_PREF_KEY]);
}

function ensureLoaded() {
  if (state.loaded || loading) return;
  loading = readSaved()
    .then((goals) => set({ loaded: true, goals }))
    .catch((e) =>
      set({ loaded: true, error: `Couldn't read your Home goals: ${e instanceof Error ? e.message : String(e)}` }),
    )
    .finally(() => {
      loading = null;
    });
}

export function useHomeGoals(): State {
  useEffect(() => {
    ensureLoaded();
  }, []);
  return useSyncExternalStore(subscribe, () => state, () => SERVER_STATE);
}

export function clearHomeGoalsError() {
  if (state.error) set({ error: null, errorKey: null });
}

/**
 * Add or remove one metric. Re-reads the saved list first, applies the rule
 * to that fresh list, shows it optimistically, then saves. A failed save
 * reverts and shows the error. At the cap nothing changes and the reason is
 * shown — an add never drops another goal.
 */
export async function toggleHomeGoalSaved(key: string): Promise<void> {
  if (state.saving) return;
  set({ saving: key, error: null, errorKey: key });
  let fresh: string[];
  try {
    fresh = await readSaved();
  } catch (e) {
    set({ saving: null, error: `Couldn't save: ${e instanceof Error ? e.message : String(e)}` });
    return;
  }
  const res = toggleHomeGoal(fresh, key);
  if (!res.ok) {
    set({
      saving: null,
      goals: fresh,
      error: res.reason === "full" ? HOME_GOALS_FULL_MESSAGE : "That metric can't be added.",
    });
    return;
  }
  set({ goals: res.goals });
  try {
    const sb = createClient();
    const { error } = await sb.auth.updateUser({
      data: { [HOME_GOALS_USER_PREF_KEY]: res.goals },
    });
    if (error) {
      set({ goals: fresh, saving: null, error: `Couldn't save: ${error.message}` });
      return;
    }
    set({ saving: null });
  } catch (e) {
    set({ goals: fresh, saving: null, error: `Couldn't save: ${e instanceof Error ? e.message : String(e)}` });
  }
}
