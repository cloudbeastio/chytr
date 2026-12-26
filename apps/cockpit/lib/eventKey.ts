/**
 * Drawer event keys → the activity behind them (T#######, gap G10).
 *
 * The calendar drawer is opened with a reconstructible key rather than a row
 * id: `legacyEventKey` is `m:<activity_id>` and `fusedEventKey` is
 * `f:<brief>:<meeting>:<gap>` (both built in `lib/cbmainOps.ts`). The drawer
 * used to resolve that key by scanning the whole timeline, which is a bounded
 * window — so a deep link to an older event rendered "Event not found" even
 * though the row existed. Recovering the activity id from the key lets the
 * drawer fetch that one row instead of widening the window for every open.
 *
 * Pure (no React, no `@/` imports) so tests import it directly under node.
 */

export function activityIdFromEventKey(key: string): string | null {
  const k = String(key || "");
  if (k.startsWith("m:")) return k.slice(2) || null;
  // A title-keyed fused row (`f:t:<title>:<occurred_at>`) has no ids at all.
  if (k.startsWith("f:t:")) return null;
  if (k.startsWith("f:")) {
    const [brief, meeting] = k.slice(2).split(":");
    // The meeting note is the richer record when both halves exist; the gap id
    // is a calendar event, never an activity, so it is deliberately ignored.
    return meeting || brief || null;
  }
  return null;
}
