"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { useTaskFirst } from "@/components/TaskFirstProvider";
import { apiGet } from "@/lib/api/client";
import {
  capabilityPreviewSearchParams,
  describeRoutePreview,
  type RoutePreviewDescription,
  type RoutePreviewResult,
} from "@/lib/capabilities/preview";

export type DeskCapabilityRow = {
  key?: string;
  label?: string;
  output?: string | null;
  inputs?: unknown;
  route?: {
    state?: string;
    chosen?: unknown;
    reason?: string;
  };
  approval_boundary?: string | null;
  example_task_id?: string | null;
};

export type DeskCapabilitiesPayload = {
  found?: boolean;
  capabilities?: DeskCapabilityRow[];
  unavailable?: string[];
};

export type DeskCapabilitiesSectionProps = {
  data: DeskCapabilitiesPayload | null;
  loading: boolean;
  error: string | null;
  /** Desk project id for preview fetch when task-first (C-routing). */
  projectId?: string;
  /** Lane C-routing wires preview; B3 leaves a named hook only. */
  onPreviewRoute?: (capabilityKey: string) => void;
};

function routeStateWords(row: DeskCapabilityRow): string {
  const state = row.route?.state ?? "unknown";
  const reason = row.route?.reason;
  if (state === "no_eligible_route" && reason === "routing_not_installed") {
    return "No routing installed";
  }
  if (state === "no_eligible_route") {
    return reason ? `No eligible route (${reason})` : "No eligible route";
  }
  return reason ? `${state} — ${reason}` : state;
}

type PreviewApiBody = {
  preview?: RoutePreviewResult | null;
  unavailable?: boolean;
};

export function DeskCapabilitiesSection({
  data,
  loading,
  error,
  projectId,
  onPreviewRoute,
}: DeskCapabilitiesSectionProps) {
  const taskFirst = useTaskFirst();
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewDesc, setPreviewDesc] = useState<RoutePreviewDescription | null>(
    null,
  );
  const [previewCandidates, setPreviewCandidates] = useState<
    RoutePreviewResult["candidates"]
  >([]);

  const runPreview = useCallback(
    async (capabilityKey: string) => {
      setPreviewKey(capabilityKey);
      setPreviewLoading(true);
      setPreviewError(null);
      setPreviewDesc(null);
      setPreviewCandidates([]);
      try {
        if (onPreviewRoute && !projectId) {
          onPreviewRoute(capabilityKey);
          return;
        }
        if (!projectId) {
          setPreviewError("Desk project id missing for preview.");
          return;
        }
        const path = capabilityPreviewSearchParams(projectId, capabilityKey);
        const body = await apiGet<PreviewApiBody>(path);
        if (body.unavailable || !body.preview) {
          setPreviewDesc(describeRoutePreview(null, { unavailable: true }));
          return;
        }
        setPreviewDesc(describeRoutePreview(body.preview));
        setPreviewCandidates(body.preview.candidates ?? []);
      } catch (e) {
        setPreviewError(e instanceof Error ? e.message : String(e));
      } finally {
        setPreviewLoading(false);
      }
    },
    [onPreviewRoute, projectId],
  );

  if (loading && !data) {
    return <p className="task-desc">Loading capabilities…</p>;
  }
  if (error) return <div className="error">{error}</div>;
  if (data?.unavailable?.includes("desk_page_read")) {
    return (
      <p className="muted task-desc">
        Capabilities unavailable until desk page read ships.
      </p>
    );
  }

  const caps = data?.capabilities ?? [];
  if (!caps.length) {
    return (
      <p className="task-desc related-list-empty">
        No capability bindings on this desk.
      </p>
    );
  }

  return (
    <section className="desk-page-section">
      <p className="task-desc">
        What can this desk do? Each row shows the expected output, inputs, route
        state and approval boundary from the binding read.
      </p>
      <ul className="desk-cap-list">
        {caps.map((row) => {
          const key = row.key ?? "";
          const showPreview =
            taskFirst && key && (projectId || onPreviewRoute);
          const panelOpen = previewKey === key;
          return (
            <li key={key || row.label} className="desk-cap-card">
              <h3 className="project-work-section-title">
                {row.label || key || "Capability"}
              </h3>
              <p className="task-desc">
                <strong>Output:</strong> {row.output?.trim() || "—"}
              </p>
              <p className="task-desc">
                <strong>Route:</strong> {routeStateWords(row)}
              </p>
              <p className="task-desc">
                <strong>Approval boundary:</strong>{" "}
                {row.approval_boundary?.trim() || "—"}
              </p>
              {row.example_task_id ? (
                <p className="task-desc">
                  <strong>Latest example:</strong>{" "}
                  <Link href={`/tasks?open=tasks:${row.example_task_id}`}>
                    Open completed task
                  </Link>
                </p>
              ) : null}
              {showPreview ? (
                <p className="task-desc">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={previewLoading && panelOpen}
                    onClick={() => {
                      void runPreview(key);
                    }}
                  >
                    Preview routing
                  </button>
                </p>
              ) : null}
              {panelOpen ? (
                <PreviewPanel
                  loading={previewLoading}
                  error={previewError}
                  description={previewDesc}
                  candidates={previewCandidates}
                />
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function PreviewPanel({
  loading,
  error,
  description,
  candidates,
}: {
  loading: boolean;
  error: string | null;
  description: RoutePreviewDescription | null;
  candidates: RoutePreviewResult["candidates"];
}) {
  if (loading) {
    return <p className="muted task-desc">Loading route preview…</p>;
  }
  if (error) {
    return <div className="error">{error}</div>;
  }
  if (!description) return null;
  return (
    <div className="desk-route-preview panel-inset">
      <p className="task-desc">
        <strong>{description.stateLabel}</strong>
        {": "}
        {description.message}
      </p>
      {candidates.length > 0 ? (
        <ul className="drawer-activity">
          {candidates.map((c, idx) => {
            const id = c.runtime_id ?? c.workflow_template_id ?? String(idx);
            const filter =
              !c.eligible && c.filtered_by
                ? `filtered: ${c.filtered_by}`
                : c.eligible
                  ? "eligible"
                  : "ineligible";
            return (
              <li key={`${c.label}-${id}`}>
                {c.label} ({c.source}, {filter})
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}