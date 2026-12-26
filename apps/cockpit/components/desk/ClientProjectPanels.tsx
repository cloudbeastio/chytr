"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { EntityRef } from "@/components/EntityRef";
import { RelatedPanel } from "@/components/RelatedPanel";
import { ProjectPanelDeskTools } from "@/components/desk/clientProjectSections";
import { ProjectEditForm } from "@/components/ProjectEditForm";
import { apiGet } from "@/lib/api/client";
import type { ProjectDetail } from "@/lib/projects";

type SpecialistGrantRow = {
  id: string;
  runtime_id: string;
  state?: string;
  expires_at?: string;
  repos?: string[];
  actions?: string[];
};

type CapabilitiesPayload = {
  ok?: boolean;
  bindings?: unknown[];
  grants?: SpecialistGrantRow[];
  unavailable?: string[];
};

type Props = {
  projectId: string;
  editing: boolean;
  onSaved: () => void;
  work?: import("@/lib/relatedWork").RelatedWork | null;
};

export function ClientProjectPanels({
  projectId,
  editing,
  onSaved,
  work: _work = null,
}: Props) {
  void _work;
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [caps, setCaps] = useState<CapabilitiesPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const [proj, capabilities] = await Promise.all([
        apiGet<ProjectDetail>(`/cockpit/api/projects/${projectId}`),
        apiGet<CapabilitiesPayload>(
          `/cockpit/api/projects/${projectId}/capabilities`,
        ),
      ]);
      setDetail(proj);
      setCaps(capabilities);
    } catch (e) {
      setDetail(null);
      setCaps(null);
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

  if (loading && !detail) {
    return <p className="task-desc">Loading client project…</p>;
  }
  if (error) return <div className="error">{error}</div>;
  if (!detail) return null;

  if (editing) {
    return (
      <ProjectEditForm
        projectId={projectId}
        project={detail.project}
        onSaved={() => {
          void load();
          onSaved();
        }}
      />
    );
  }

  const { project, related, pulse } = detail;
  const ownerId =
    typeof project.owner_user_id === "string" ? project.owner_user_id : null;
  const grants = caps?.grants ?? [];
  const grantsUnavailable = caps?.unavailable?.includes("specialist_grants_list");

  return (
    <section className="drawer-section client-project-panels">
      <ClientProjectHeader pulse={pulse} project={project} ownerId={ownerId} />

      <RelatedPanel table="projects" id={projectId} />

      <ClientProjectOverview related={related} pulse={pulse} />

      <ProjectPanelDeskTools
        projectId={projectId}
        detail={detail}
        onSaved={onSaved}
        reload={() => void load()}
        clientWorkOnly
      />

      <div className="desk-drawer-section">
        <h4 className="project-work-section-title">Specialist access</h4>
        <p className="muted task-desc">
          Enforcement uses active grants only (expired or revoked grants do not
          expand scope).
        </p>
        {grantsUnavailable ? (
          <p className="muted task-desc">Specialist grant read unavailable.</p>
        ) : grants.length ? (
          <ul className="drawer-activity">
            {grants.map((g) => (
              <li key={g.id}>
                <span className="atype">{g.state || "unknown"}</span>
                <span className="asummary">
                  <EntityRef table="agent_runtimes" id={g.runtime_id} noGlyph />
                  {g.expires_at
                    ? ` · expires ${new Date(g.expires_at).toLocaleDateString()}`
                    : ""}
                  {(g.actions?.length ?? 0) > 0
                    ? ` · actions: ${g.actions!.join(", ")}`
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="task-desc related-list-empty">No specialist grants.</p>
        )}
      </div>

      <p className="task-desc drawer-footnote">
        Sold-to and party rows:{" "}
        {related.account ? (
          <EntityRef
            table="accounts"
            id={related.account.id}
            label={related.account.name || undefined}
            noGlyph
          />
        ) : (
          "—"
        )}
        {" · "}
        <Link href={`/desks/${projectId}`}>Open project desk</Link>
      </p>
    </section>
  );
}

function ClientProjectHeader({
  pulse,
  project,
  ownerId,
}: {
  pulse: ProjectDetail["pulse"];
  project: ProjectDetail["project"];
  ownerId: string | null;
}) {
  const risk =
    pulse && !pulse.route_ok
      ? pulse.route_detail || "Routing risk"
      : (pulse?.stuck_tasks ?? 0) > 0
        ? `${pulse?.stuck_tasks} stuck tasks`
        : "None flagged";
  return (
    <div className="desk-drawer-head">
      <p className="task-desc">
        <strong>Outcome:</strong>{" "}
        {(typeof project.summary === "string" && project.summary.trim()) ||
          project.name ||
          "—"}
      </p>
      <p className="task-desc">
        <strong>Lead:</strong>{" "}
        {ownerId ? <EntityRef table="users" id={ownerId} /> : "—"}
      </p>
      <p className="task-desc">
        <strong>Next milestone:</strong>{" "}
        {pulse?.next_tasks != null ? `${pulse.next_tasks} in queue` : "—"}
      </p>
      <p className="task-desc">
        <strong>Risk:</strong> {risk}
      </p>
    </div>
  );
}

function ClientProjectOverview({
  related,
  pulse,
}: {
  related: ProjectDetail["related"];
  pulse: ProjectDetail["pulse"];
}) {
  const blockers: string[] = [];
  if (pulse && pulse.stuck_tasks > 0) {
    blockers.push(`${pulse.stuck_tasks} stuck task(s)`);
  }
  if (pulse && !pulse.route_ok) {
    blockers.push(pulse.route_detail || "Dispatch route unsatisfied");
  }
  return (
    <div className="desk-drawer-section">
      <h4 className="project-work-section-title">Overview</h4>
      <p className="task-desc">
        <strong>Deliverables:</strong> see milestones and close-out in desk tools
        below.
      </p>
      <p className="task-desc">
        <strong>Commitments:</strong>{" "}
        {related.tasks?.length
          ? `${related.tasks.length} linked task(s)`
          : "None linked"}
      </p>
      <p className="task-desc">
        <strong>Blockers:</strong>{" "}
        {blockers.length ? blockers.join("; ") : "None flagged"}
      </p>
    </div>
  );
}