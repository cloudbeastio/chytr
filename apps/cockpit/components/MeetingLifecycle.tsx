"use client";

import { useState, type ReactNode } from "react";
import { RelatedChips } from "@/components/RelatedChips";
import { TimelineCardWork } from "@/components/TimelineCardWork";
import { wikiUrl } from "@/lib/cbmainOps";
import type { RelatedWork } from "@/lib/relatedWork";
import { formatSummaryHtml } from "@/lib/timelineFormat";
import type { MeetingDoc, MeetingLifecycle } from "@/lib/timelineLifecycle";

function Section({
  title,
  children,
  empty,
}: {
  title: string;
  children?: ReactNode;
  empty?: boolean;
}) {
  return (
    <section className="meeting-section">
      <h4 className="meeting-section-h">{title}</h4>
      {empty ? (
        <p className="timeline-work-empty">None yet.</p>
      ) : (
        children
      )}
    </section>
  );
}

function ExpandBody({
  summary,
  body,
  href,
  linkLabel,
}: {
  summary: string | null;
  body: string | null;
  href: string | null;
  linkLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const preview = summary || "";
  const hasMore = Boolean(body && body.length > (preview.length || 0) + 40);
  return (
    <div>
      {preview ? (
        <div
          className="exec-summary"
          dangerouslySetInnerHTML={{ __html: formatSummaryHtml(preview) }}
        />
      ) : (
        <p className="timeline-work-empty">No summary yet.</p>
      )}
      {hasMore ? (
        <button
          type="button"
          className="btn btn-tiny"
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "Hide full text" : "Show full text"}
        </button>
      ) : null}
      {open && body ? (
        <pre className="meeting-card-preview">{body}</pre>
      ) : null}
      {href ? (
        <div className="actions">
          <a href={href} target="_blank" rel="noreferrer">
            {linkLabel}
          </a>
        </div>
      ) : null}
    </div>
  );
}

function DocBlock({
  doc,
  emptyLabel,
  linkLabel,
}: {
  doc: MeetingDoc | null;
  emptyLabel: string;
  linkLabel: string;
}) {
  if (!doc) {
    return <p className="timeline-work-empty">{emptyLabel}</p>;
  }
  return (
    <ExpandBody
      summary={doc.summary}
      body={doc.body}
      href={wikiUrl(doc.wiki_path)}
      linkLabel={linkLabel}
    />
  );
}

/**
 * Decision-first meeting card body. Order is the inverse of capture:
 * approvals → the operator's actions → DB writes → entities → notes → brief → invite.
 */
export function MeetingLifecycleSections({
  life,
  work,
  onAddTask,
  onAddComment,
  onChanged,
}: {
  life: MeetingLifecycle;
  work?: RelatedWork | null;
  onAddTask: () => void;
  onAddComment: () => void;
  onChanged: () => void;
}) {
  const invite = life.invite;
  const mergedWork: RelatedWork = {
    tasks: life.tasks,
    comments: work?.comments || [],
    approvals: life.approvals,
    activities: work?.activities,
  };

  return (
    <div className="meeting-lifecycle">
      <Section title="7. Final approvals" empty={!life.approvals.length}>
        <TimelineCardWork
          work={{ ...mergedWork, tasks: [], activities: [] }}
          onAddTask={onAddTask}
          onAddComment={onAddComment}
          onChanged={onChanged}
          hideTasks
          hideActivity
          hideLabels
        />
      </Section>

      <Section title="6. Action items — what the operator needs to do">
        {life.tasks.length ? null : (
          <p className="timeline-work-empty">Nothing for the operator yet.</p>
        )}
        <TimelineCardWork
          work={{ ...mergedWork, approvals: [], activities: [] }}
          onAddTask={onAddTask}
          onAddComment={onAddComment}
          onChanged={onChanged}
          hideApprovals
          hideActivity
          hideLabels
        />
      </Section>

      <Section title="5. DB updates" empty={!life.db_updates.length}>
        <ul className="timeline-work-list">
          {life.db_updates.map((u, i) => (
            <li key={`${u.kind}-${i}`} className="timeline-work-row">
              <div className="timeline-work-main">
                <span className="chip chip-shared">{u.kind}</span>{" "}
                <span className="related-work-title">{u.label}</span>
                {u.detail ? (
                  <span className="timeline-work-when"> · {u.detail}</span>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="4. Linked entities discussed" empty={!life.related.length}>
        <RelatedChips related={life.related} />
      </Section>

      <Section
        title="3. Transcripts and notes"
        empty={!life.notes && !life.transcript}
      >
        <DocBlock
          doc={life.notes}
          emptyLabel="No notes yet."
          linkLabel="meeting notes"
        />
        {life.transcript ? (
          <ExpandBody
            summary="Transcript captured."
            body={life.transcript}
            href={null}
            linkLabel="transcript"
          />
        ) : null}
      </Section>

      <Section title="2. Meeting brief" empty={!life.brief}>
        <DocBlock
          doc={life.brief}
          emptyLabel="No brief yet."
          linkLabel="brief"
        />
      </Section>

      <Section title="1. Meeting invite" empty={!invite}>
        {invite ? (
          <dl className="meeting-invite">
            <div>
              <dt>What</dt>
              <dd>{invite.what || "—"}</dd>
            </div>
            <div>
              <dt>When</dt>
              <dd>{invite.when || "—"}</dd>
            </div>
            <div>
              <dt>Where</dt>
              <dd>
                {invite.html_link && invite.where === invite.html_link ? (
                  <a href={invite.html_link} target="_blank" rel="noreferrer">
                    {invite.where}
                  </a>
                ) : invite.where ? (
                  invite.html_link ? (
                    <>
                      {invite.where}{" "}
                      <a href={invite.html_link} target="_blank" rel="noreferrer">
                        calendar
                      </a>
                    </>
                  ) : (
                    invite.where
                  )
                ) : (
                  "—"
                )}
              </dd>
            </div>
            {invite.attendees.length ? (
              <div>
                <dt>Who</dt>
                <dd>{invite.attendees.join(", ")}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}
      </Section>
    </div>
  );
}
