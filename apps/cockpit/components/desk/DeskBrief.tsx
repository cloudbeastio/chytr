"use client";

import Link from "next/link";
import {
  formatTopExceptionSummary,
  topExceptionActionHref,
  type TopExceptionPayload,
} from "@/lib/desk/topException";
import { deskViewLeadQuestion, type DeskShellView } from "@/lib/desk/deskViews";

type OverviewSlice = {
  mandate?: string | null;
  reports_to?: { name?: string } | null;
  next_commitment?: { title?: string; target_date?: string } | null;
  last_verified_outcome?: { title?: string } | null;
  top_exception?: TopExceptionPayload;
};

type Props = {
  deskName: string;
  shellView: DeskShellView;
  overview: OverviewSlice | null;
  workSectionHref: string;
};

export function DeskBrief({
  deskName,
  shellView,
  overview,
  workSectionHref,
}: Props) {
  const ex = overview?.top_exception ?? null;
  const exSummary = formatTopExceptionSummary(ex);
  const exHref = topExceptionActionHref(ex);
  const reportsTo =
    overview?.reports_to &&
    typeof overview.reports_to === "object" &&
    typeof overview.reports_to.name === "string"
      ? overview.reports_to.name
      : null;

  return (
    <header className="desk-page-brief">
      <p className="muted task-desc desk-page-crumb">
        Organization / Desks / {deskName}
      </p>
      <h1 className="desk-page-title">{deskName}</h1>
      <p className="task-desc desk-page-mandate">
        {overview?.mandate?.trim() || "—"}
      </p>
      <p className="task-desc muted">
        {reportsTo ? <>Reports to {reportsTo}</> : null}
        {reportsTo ? " · " : null}
        <span>{deskViewLeadQuestion(shellView)}</span>
      </p>

      {exSummary ? (
        <div className="desk-page-exception" role="status">
          <h2 className="project-work-section-title">Needs attention</h2>
          <p className="task-desc">{exSummary}</p>
          {exHref ? (
            <p className="task-desc">
              <Link href={exHref}>Open decision →</Link>
            </p>
          ) : (
            <p className="task-desc">
              <Link href={workSectionHref}>View all work →</Link>
            </p>
          )}
        </div>
      ) : (
        <div className="desk-page-exception desk-page-exception-quiet">
          <h2 className="project-work-section-title">Needs attention</h2>
          <p className="task-desc related-list-empty">Nothing needs intervention.</p>
          {overview?.next_commitment?.title ? (
            <p className="task-desc">
              <strong>Next commitment:</strong> {overview.next_commitment.title}
              {overview.next_commitment.target_date
                ? ` · ${overview.next_commitment.target_date}`
                : ""}
            </p>
          ) : overview?.last_verified_outcome?.title ? (
            <p className="task-desc">
              <strong>Recent result:</strong>{" "}
              {overview.last_verified_outcome.title}
            </p>
          ) : null}
        </div>
      )}
    </header>
  );
}