"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { EntityRef } from "@/components/EntityRef";
import { useTaskFirst } from "@/components/TaskFirstProvider";
import { apiGet } from "@/lib/api/client";
import { deskPageHref } from "@/lib/desk/deskViews";
import {
  formatTopExceptionSummary,
  type TopExceptionPayload,
} from "@/lib/desk/topException";
import type { ProjectDetail } from "@/lib/projects";

type DeskOverviewRead = {
  found?: boolean;
  mandate?: string | null;
  top_exception?: TopExceptionPayload;
  next_commitment?: { title?: string; target_date?: string } | null;
  unavailable?: string[];
};

type Props = {
  projectId: string;
  onSaved: () => void;
};

export function RoleDeskPanels({ projectId }: Props) {
  const taskFirst = useTaskFirst();
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [overview, setOverview] = useState<DeskOverviewRead | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const [proj, ov] = await Promise.all([
        apiGet<ProjectDetail>(`/cockpit/api/projects/${projectId}`),
        apiGet<DeskOverviewRead>(
          `/cockpit/api/projects/${projectId}/page?section=overview`,
        ),
      ]);
      setDetail(proj);
      setOverview(ov);
    } catch (e) {
      setDetail(null);
      setOverview(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);
  useOnDrawerRefresh(() => load(true));

  if (loading && !detail) return <p className="task-desc">Loading desk…</p>;
  if (error) return <div className="error">{error}</div>;
  if (!detail?.project) return null;

  const project = detail.project;
  const pulse = detail.pulse;
  const ownerId =
    typeof project.owner_user_id === "string" ? project.owner_user_id : null;
  const ovUnavailable =
    overview?.unavailable?.includes("desk_page_read") ||
    (overview && overview.found === false && !overview.mandate);
  const topLine = formatTopExceptionSummary(overview?.top_exception ?? null);
  const deskHref = taskFirst ? deskPageHref(projectId) : null;

  return (
    <section className="drawer-section role-desk-panels">
      <div className="desk-drawer-head">
        <h3 className="desk-tools-head">Role desk</h3>
        <p className="task-desc">
          <strong>Mandate:</strong>{" "}
          {overview?.mandate?.trim() ||
            (typeof project.summary === "string" && project.summary.trim()) ||
            project.name ||
            "—"}
        </p>
        <p className="task-desc">
          <strong>Lead:</strong>{" "}
          {ownerId ? <EntityRef table="users" id={ownerId} /> : "—"}
        </p>
        <p className="task-desc">
          <strong>Routing:</strong>{" "}
          {pulse?.route_ok ? (
            <span className="chip chip-ok">Healthy</span>
          ) : (
            <span className="chip chip-warn">
              {pulse?.route_detail || "Route issue"}
            </span>
          )}
        </p>
      </div>

      <div className="desk-drawer-section">
        <h4 className="project-work-section-title">Overview</h4>
        {ovUnavailable ? (
          <p className="muted task-desc">Desk overview read unavailable.</p>
        ) : null}
        {topLine ? (
          <p className="task-desc">
            <strong>Top exception:</strong> {topLine}
          </p>
        ) : (
          <p className="task-desc related-list-empty">No open exceptions.</p>
        )}
        {overview?.next_commitment?.title ? (
          <p className="task-desc">
            <strong>Next commitment:</strong> {overview.next_commitment.title}
            {overview.next_commitment.target_date
              ? ` · ${overview.next_commitment.target_date}`
              : ""}
          </p>
        ) : null}
      </div>

      <div className="desk-drawer-section">
        <h4 className="project-work-section-title">Work</h4>
        <p className="task-desc">
          {deskHref ? (
            <Link href={deskPageHref(projectId, "work")}>
              Open the desk work section for handoffs and owned tasks →
            </Link>
          ) : (
            "Open the desk work section for handoffs and owned tasks."
          )}
        </p>
      </div>

      <div className="desk-drawer-section">
        <h4 className="project-work-section-title">Details</h4>
        {deskHref ? (
          <ul className="drawer-activity">
            <li>
              <Link href={deskPageHref(projectId, "capabilities")}>
                Capabilities
              </Link>
            </li>
            <li>
              <Link href={deskPageHref(projectId, "knowledge")}>Knowledge</Link>
            </li>
          </ul>
        ) : null}
        {deskHref ? (
          <p className="task-desc" style={{ marginTop: 8 }}>
            <Link href={deskHref} className="btn btn-primary">
              Open desk
            </Link>
          </p>
        ) : null}
      </div>
    </section>
  );
}