"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

/**
 * Shared refresh control for every Cockpit entity drawer (T#######).
 *
 * A drawer host calls `useDrawerRefresh()`, puts `<DrawerRefreshButton>` in its
 * header, and wraps its body in `<DrawerRefreshTickContext.Provider value={tick}>`.
 * Every panel inside that fetches its own data (comments, timeline, linked
 * items, line items…) calls `useOnDrawerRefresh(load)` and refetches IN PLACE
 * when the tick bumps — nothing remounts, so the drawer stays on the same
 * record and the same tab. The drawer's scroll position is saved before the
 * bump and restored once the panels have refilled.
 *
 * Hosts whose data comes from a parent (props) pass `onRefresh` instead of —
 * or alongside — the tick; `refresh()` awaits it so the spinner tracks it.
 */
export function useDrawerRefresh(opts?: { onRefresh?: () => void | Promise<void> }) {
  const [tick, setTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const scrollEl = useRef<HTMLElement | null>(null);
  const savedTop = useRef(0);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const onRefreshRef = useRef(opts?.onRefresh);
  onRefreshRef.current = opts?.onRefresh;

  useEffect(
    () => () => {
      timers.current.forEach(clearTimeout);
    },
    [],
  );

  /** `from` is the clicked button; the nearest `.drawer` is the scroll container. */
  const refresh = useCallback(async (from?: HTMLElement | null) => {
    const el = (from?.closest(".drawer") as HTMLElement | null) ?? scrollEl.current;
    scrollEl.current = el;
    savedTop.current = el?.scrollTop ?? 0;
    setRefreshing(true);
    setTick((n) => n + 1);
    try {
      await onRefreshRef.current?.();
    } catch {
      // The host surfaces its own load errors; the control just stops spinning.
    }
    // Body remounts and refetches async — restore scroll as content refills.
    timers.current.forEach(clearTimeout);
    timers.current = [150, 500, 1200].map((ms) =>
      setTimeout(() => {
        if (scrollEl.current) scrollEl.current.scrollTop = savedTop.current;
      }, ms),
    );
    timers.current.push(setTimeout(() => setRefreshing(false), 600));
  }, []);

  return { tick, refreshing, refresh };
}

export function DrawerRefreshButton({
  onRefresh,
  refreshing,
  disabled,
}: {
  onRefresh: (from: HTMLElement | null) => void;
  refreshing: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="btn btn-ghost drawer-refresh"
      onClick={(e) => onRefresh(e.currentTarget)}
      disabled={refreshing || disabled}
      aria-label="Refresh drawer"
      aria-busy={refreshing}
      title="Refresh — reload this record and its related panels"
    >
      <span
        className={`drawer-refresh-icon${refreshing ? " spinning" : ""}`}
        aria-hidden="true"
      >
        ↻
      </span>
      {refreshing ? " Refreshing…" : " Refresh"}
    </button>
  );
}

/**
 * The refresh tick of the nearest drawer host. 0 outside any drawer; bumps by
 * one each time the host's Refresh control is clicked.
 */
export const DrawerRefreshTickContext = createContext(0);

export function useDrawerRefreshTick(): number {
  return useContext(DrawerRefreshTickContext);
}

/**
 * Runs `fn` each time the enclosing drawer's Refresh control is clicked — not
 * on mount (the panel's own mount effect does the first load). Use it in any
 * panel that fetches its own data so a drawer refresh refetches it in place.
 */
export function useOnDrawerRefresh(fn: () => unknown): void {
  const tick = useDrawerRefreshTick();
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const seen = useRef(tick);
  useEffect(() => {
    if (tick === seen.current) return;
    seen.current = tick;
    void fnRef.current();
  }, [tick]);
}
