/**
 * IRAC (Issue / Rules / Analysis / Conclusion) rendering block.
 *
 * Extracted from `components/ApprovalsList.tsx` per the swipe-deck design doc.
 * Field parsing lives in `lib/irac.ts` so object-valued analysis (T#######)
 * cannot crash the Approvals page.
 */

import type { ReactNode } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import {
  iracPoints,
  parseMeetingNoteAnalysis,
  type Irac,
  type MeetingNoteAnalysis,
} from "@/lib/irac";
import { linkifySegments } from "@/lib/prLink";

export type { Irac } from "@/lib/irac";
export { iracPoints } from "@/lib/irac";

/**
 * Render one IRAC point with bare URLs turned into anchors (the operator, 2026-08-09).
 */
export function IracText({ text }: { text: string }) {
  const segments = linkifySegments(text);
  if (segments.length === 1 && !segments[0].href) return <>{text}</>;
  return (
    <>
      {segments.map((seg, i) =>
        seg.href ? (
          <a key={i} href={seg.href} target="_blank" rel="noreferrer">
            {seg.text}
          </a>
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
    </>
  );
}

function fmtWhen(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function IracMeetingNotes({ notes }: { notes: MeetingNoteAnalysis[] }) {
  const drawer = useEntityDrawerOptional();
  return (
    <ul
      className="task-desc"
      style={{
        margin: 0,
        paddingLeft: "1.1rem",
        listStyleType: "disc",
      }}
    >
      {notes.map((note) => {
        const label = note.note_summary || "meeting note";
        const when = fmtWhen(note.note_occurred_at);
        const openNote = () => drawer?.openEntity("activities", note.note_id);
        return (
          <li key={note.note_id} style={{ marginBottom: "0.35rem" }}>
            {drawer ? (
              <button
                type="button"
                className="btn-link"
                onClick={openNote}
                title="Open meeting note in drawer"
              >
                {label}
              </button>
            ) : (
              <span>{label}</span>
            )}
            {when ? <span className="meta"> · {when}</span> : null}
            {note.candidates.length ? (
              <ul
                style={{
                  margin: "0.15rem 0 0",
                  paddingLeft: "1.1rem",
                  listStyleType: "circle",
                }}
              >
                {note.candidates.map((c) => {
                  const candLabel =
                    c.calendar_summary || "calendar event";
                  const score =
                    c.score != null ? ` (score ${c.score})` : "";
                  const candWhen = fmtWhen(c.calendar_occurred_at);
                  const openCal = () =>
                    drawer?.openEntity("activities", c.calendar_event_id);
                  return (
                    <li key={c.calendar_event_id}>
                      {drawer ? (
                        <button
                          type="button"
                          className="btn-link"
                          onClick={openCal}
                          title="Open calendar event in drawer"
                        >
                          {candLabel}
                          {score}
                        </button>
                      ) : (
                        <span>
                          {candLabel}
                          {score}
                        </span>
                      )}
                      {candWhen ? (
                        <span className="meta"> · {candWhen}</span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function IracField({
  label,
  points,
  chip,
  structured,
}: {
  label: string;
  points: string[];
  chip: ReactNode;
  structured?: MeetingNoteAnalysis[] | null;
}) {
  if (structured?.length) {
    return (
      <div style={{ marginBottom: "0.35rem" }}>
        <span
          style={{
            display: "block",
            fontSize: "0.62rem",
            fontWeight: 700,
            letterSpacing: "0.08em",
            textTransform: "uppercase",
            opacity: 0.6,
          }}
        >
          {label}
        </span>
        <IracMeetingNotes notes={structured} />
      </div>
    );
  }
  if (!points.length) return null;
  return (
    <div style={{ marginBottom: "0.35rem" }}>
      <span
        style={{
          display: "block",
          fontSize: "0.62rem",
          fontWeight: 700,
          letterSpacing: "0.08em",
          textTransform: "uppercase",
          opacity: 0.6,
        }}
      >
        {label}
      </span>
      {points.length > 1 ? (
        <ul
          className="task-desc"
          style={{
            margin: 0,
            paddingLeft: "1.1rem",
            listStyleType: "disc",
          }}
        >
          {points.map((p, i) => (
            <li key={i} style={{ marginBottom: "0.15rem" }}>
              <IracText text={p} />
              {i === points.length - 1 ? chip : null}
            </li>
          ))}
        </ul>
      ) : (
        <span className="task-desc" style={{ marginBottom: 0 }}>
          <IracText text={points[0]} />
          {chip}
        </span>
      )}
    </div>
  );
}

export function IracBlock({ irac }: { irac: Irac }) {
  const meetingNotes = parseMeetingNoteAnalysis(irac.analysis);
  const parts: Array<{
    label: string;
    points: string[];
    structured?: MeetingNoteAnalysis[] | null;
  }> = [
    { label: "Issue", points: iracPoints(irac.issue, false) },
    { label: "Rules", points: iracPoints(irac.rules, true) },
    {
      label: "Analysis",
      points: meetingNotes ? [] : iracPoints(irac.analysis, true),
      structured: meetingNotes,
    },
    { label: "Conclusion", points: iracPoints(irac.conclusion, false) },
  ];
  return (
    <div className="irac" style={{ marginBottom: "0.65rem" }}>
      {parts.map(({ label, points, structured }) => {
        const chip =
          label === "Conclusion" && irac.confidence ? (
            <span className="chip" style={{ marginLeft: "0.4rem" }}>
              {irac.confidence}
            </span>
          ) : null;
        return (
          <IracField
            key={label}
            label={label}
            points={points}
            chip={chip}
            structured={structured}
          />
        );
      })}
    </div>
  );
}
