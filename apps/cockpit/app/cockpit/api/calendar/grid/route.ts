import { getCalendarGrid } from "@/lib/cbmainOps";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/**
 * GET /cockpit/api/calendar/grid — lean event projection for Calendar's
 * Month/Day/Multi-day/List views (T#######). Skips the per-item task/comment/
 * approval/lifecycle enrichment `/cockpit/api/timeline` does — a grid cell or
 * lean row never renders that. Opening an event (`CalendarEventBody`) still
 * calls `/cockpit/api/timeline` for the one event's full card.
 *
 * Optional `from`/`to` (ISO, T####### — month-scoped query): forwarded to the
 * `cockpit_data` RPC's `p_from`/`p_to`, which bound the fused-timeline arms to
 * that window server-side instead of always pulling the full unbounded
 * history. Omitted → unbounded (unchanged prior behavior).
 */
export async function GET(req: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const url = new URL(req.url);
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    const events = await getCalendarGrid(auth.sb, { from, to });
    return jsonOk({ ok: true, events });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
