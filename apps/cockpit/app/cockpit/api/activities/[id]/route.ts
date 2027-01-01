import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/**
 * GET /cockpit/api/activities/[id] — ONE activity, by id (T#######, gap G10).
 *
 * Why this exists: the calendar event drawer used to reconstruct an event by
 * fetching the whole timeline (`/cockpit/api/timeline`) and searching it for a
 * matching key. The timeline is a bounded window, so a deep link to an event
 * outside that window — exactly what an `activity → calendar event` link
 * produces for an older meeting — rendered "Event not found" even though the
 * row was sitting in the table. A single-row read by id has no window.
 *
 * Shaped to `TimelineItem` (`lib/cbmainOps.ts`) so the existing `MeetingCard`
 * renders it unchanged — the drawer falls back to this, it does not fork a
 * second card.
 *
 * Session JWT only; RLS is the boundary.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `public.activities` has NO `domain` column — the wall side is carried in
 * `metadata.domain` (`(internal agent config)`, "activities.metadata.domain";
 * the only domain column on the table is the unrelated `domain_id` uuid).
 * Selecting `domain` made PostgREST reject the whole select, so this route
 * returned 500 on every call and the deep link it exists to fix stayed broken.
 */
const SELECT =
  "id, type, source, source_id, occurred_at, summary, content, metadata, calendar_event_id";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { id } = await params;
  const rid = String(id || "").trim();
  if (!UUID_RE.test(rid)) return jsonErr("id must be a uuid", 400);

  try {
    const { data, error } = await auth.sb
      .from("activities")
      .select(SELECT)
      .eq("id", rid)
      .maybeSingle();
    if (error) return jsonErr(error.message, 500);
    if (!data) return jsonErr("activity not found", 404);

    const row = data as unknown as Record<string, unknown>;
    const content = typeof row.content === "string" ? row.content : null;
    const metadata = (row.metadata as Record<string, unknown> | null) ?? null;
    const domain = typeof metadata?.domain === "string" ? metadata.domain : null;
    return jsonOk({
      ok: true,
      activity: {
        id: row.id,
        type: row.type ?? null,
        source: row.source ?? null,
        source_id: row.source_id ?? null,
        occurred_at: row.occurred_at ?? null,
        summary: row.summary ?? null,
        content_preview: content ? content.slice(0, 2000) : null,
        // A brief is read in full on the calendar event; a preview would cut it off.
        brief_body: row.type === "wiki_meeting_brief" ? content : null,
        metadata,
        domain,
        calendar_event_id: row.calendar_event_id ?? null,
      },
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
