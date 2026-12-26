"use client";

import Link from "next/link";
import { EntityRef } from "@/components/EntityRef";
import {
  relatedWorkHasItems,
  type RelatedWork,
} from "@/lib/relatedWork";

/**
 * Open tasks / pending approvals / open comments under a card or drawer.
 *
 * T####### §6 marks this component for retirement in favour of
 * `RelatedPanel`, and it is **not** deleted here: it is still mounted by
 * `EntityDrawer.tsx:915` and `EntityMirror.tsx:857`, both outside this lane's
 * file list, and a component cannot be retired from one side of its call
 * sites. What is fixed now is the §2 dead end — "`RelatedWorkFooter` items all
 * plain text" — every row is an `EntityRef`, so the task, approval or comment
 * it names opens in the drawer (and cmd-clicks to its own tab).
 *
 * The group header keeps its list link: that one IS a list affordance ("show
 * me the open approvals"), not a record name, which is the thing §4.1 forbids
 * pointing at a generic page.
 */
export function RelatedWorkFooter({
  work,
  compact = false,
}: {
  work?: RelatedWork | null;
  /** Tighter list for entity cards. */
  compact?: boolean;
}) {
  if (!relatedWorkHasItems(work)) return null;
  const tasks = work!.tasks;
  const comments = work!.comments;
  const approvals = work!.approvals;

  return (
    <div className={`related-work${compact ? " related-work-compact" : ""}`}>
      {approvals.length ? (
        <div className="related-work-group">
          <div className="related-work-label">
            Approvals{" "}
            <Link href="/approvals" className="related-work-more">
              open
            </Link>
          </div>
          <ul>
            {approvals.map((a) => (
              <li key={a.id}>
                <span className="chip chip-shared">{a.item_type}</span>{" "}
                <span className="related-work-title">
                  <EntityRef
                    table="approvals"
                    id={a.id}
                    label={a.title || a.item_type}
                    noGlyph
                  />
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {tasks.length ? (
        <div className="related-work-group">
          <div className="related-work-label">
            Tasks{" "}
            <Link href="/tasks" className="related-work-more">
              open
            </Link>
          </div>
          <ul>
            {tasks.map((t) => (
              <li key={t.id}>
                <span className="chip chip-CB">{t.status}</span>{" "}
                <span className="related-work-title">
                  <EntityRef table="tasks" id={t.id} label={t.title} noGlyph />
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {comments.length ? (
        <div className="related-work-group">
          <div className="related-work-label">
            Comments{" "}
            <Link href="/comments" className="related-work-more">
              open
            </Link>
          </div>
          <ul>
            {comments.map((c) => (
              <li key={c.id}>
                <span className="chip chip-shared">{c.status}</span>{" "}
                <span className="related-work-title">
                  <EntityRef table="comments" id={c.id} label={c.body} noGlyph />
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
