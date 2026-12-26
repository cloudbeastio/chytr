/**
 * POST /cockpit/api/timeline/link — the operator stamps meeting_note.metadata.event_id
 * so the fused timeline joins the Gap invite to extracted notes.
 *
 * Immediate apply (human correction, not a Gap-action proposal). RLS on
 * activities_update (is_owner / is_admin) is the write gate.
 */
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import {
  alreadyLinkedConflict,
  mergeMeetingEventId,
  validateTimelineLinkInput,
  type TimelineLinkInput,
} from "@/lib/timelineLink";

export const runtime = "nodejs";

type ActRow = {
  id: string;
  type: string | null;
  source_id: string | null;
  metadata: Record<string, unknown> | null;
  raw_payload: Record<string, unknown> | null;
};

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function calendarEventId(row: ActRow): string | null {
  const raw = asRecord(row.raw_payload);
  const fromRaw = typeof raw.event_id === "string" ? raw.event_id.trim() : "";
  const fromSource = String(row.source_id || "").trim();
  return fromRaw || fromSource || null;
}

export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const parsed = validateTimelineLinkInput(
    await readJson<TimelineLinkInput>(request),
  );
  if (!parsed.ok) return jsonErr(parsed.error, 400);

  try {
    const { data: meeting, error: meetingErr } = await auth.sb
      .from("activities")
      .select("id, type, source_id, metadata, raw_payload")
      .eq("id", parsed.meeting_activity_id)
      .eq("type", "meeting_note")
      .limit(1)
      .maybeSingle();
    if (meetingErr) return jsonErr(meetingErr.message, 500);
    if (!meeting) return jsonErr("meeting_note not found", 404);

    const meetingRow = meeting as ActRow;
    const existingEventId =
      typeof meetingRow.metadata?.event_id === "string"
        ? meetingRow.metadata.event_id
        : null;
    if (existingEventId === parsed.event_id) {
      return jsonOk({
        ok: true,
        already_linked: true,
        event_id: parsed.event_id,
        meeting_activity_id: parsed.meeting_activity_id,
      });
    }
    const conflict = alreadyLinkedConflict(
      existingEventId,
      parsed.event_id,
      parsed.replace,
    );
    if (conflict) return jsonErr(conflict, 409);

    const { data: cals, error: calErr } = await auth.sb
      .from("activities")
      .select("id, type, source_id, metadata, raw_payload")
      .eq("type", "calendar_event")
      .or(
        `source_id.eq.${parsed.event_id},raw_payload->>event_id.eq.${parsed.event_id}`,
      )
      .limit(5);
    if (calErr) return jsonErr(calErr.message, 500);
    const cal = ((cals || []) as ActRow[]).find(
      (row) => calendarEventId(row) === parsed.event_id,
    );
    if (!cal) return jsonErr("calendar event not found for event_id", 404);

    const nextMeta = mergeMeetingEventId(meetingRow.metadata, parsed.event_id, {
      linked_by: auth.user.id,
      linked_at: new Date().toISOString(),
      calendar_activity_id: cal.id,
    });

    const { error: updErr } = await auth.sb
      .from("activities")
      .update({ metadata: nextMeta })
      .eq("id", parsed.meeting_activity_id)
      .eq("type", "meeting_note");
    if (updErr) return jsonErr(updErr.message, 500);

    return jsonOk({
      ok: true,
      already_linked: false,
      event_id: parsed.event_id,
      meeting_activity_id: parsed.meeting_activity_id,
      calendar_activity_id: cal.id,
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
