"use client";

import { useEffect } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import {
  WORKFLOWS_CHANGED_EVENT,
  workflowCreateDrawerId,
} from "@/lib/workflowSetup";
import type { WorkflowTemplateListRow } from "@/lib/workflows";

export type WorkflowDeskOption = { id: string; name: string };

export function WorkflowTemplatesPanel({
  projectId,
  templates,
  showDesk = false,
  title = "Workflow Templates",
  onSaved,
}: {
  projectId?: string;
  templates: Array<
    Pick<WorkflowTemplateListRow, "id" | "name" | "slug" | "status" | "enabled"> &
      Partial<WorkflowTemplateListRow> & {
        cross_desk_targets?: Array<{
          id: string | null;
          slug: string | null;
          name: string | null;
        }>;
      }
  >;
  desks?: WorkflowDeskOption[];
  showDesk?: boolean;
  title?: string;
  onSaved: () => void;
}) {
  const drawer = useEntityDrawerOptional();

  useEffect(() => {
    function onChanged() {
      onSaved();
    }
    window.addEventListener(WORKFLOWS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(WORKFLOWS_CHANGED_EVENT, onChanged);
  }, [onSaved]);

  function openCreate() {
    drawer?.openEntity("workflows", workflowCreateDrawerId(projectId));
  }

  function openEdit(id: string) {
    drawer?.openEntity("workflows", id);
  }

  return (
    <>
      <div className="wf-toolbar">
        <h4 className="project-work-section-title">{title}</h4>
        <button type="button" className="linkish" onClick={openCreate}>
          New
        </button>
      </div>
      {templates.length ? (
        <ul className="drawer-activity">
          {templates.map((wt) => (
            <li key={wt.id}>
              <span className="atype">
                {wt.status}
                {wt.enabled ? "" : " · off"}
              </span>
              <span className="asummary">
                <button
                  type="button"
                  className="linkish"
                  onClick={() => openEdit(wt.id)}
                >
                  {wt.name || wt.slug || wt.id}
                </button>
                {showDesk && (wt.project_name || wt.project_slug)
                  ? ` · ${wt.project_name || wt.project_slug}`
                  : ""}
                {wt.step_count != null ? ` · ${wt.step_count} steps` : ""}
                {wt.has_filter ? " · filter" : ""}
                {wt.cross_desk_targets?.length
                  ? ` · → ${wt.cross_desk_targets
                      .map((d) => d.name || d.slug || d.id)
                      .join(", ")}`
                  : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <div className="wf-empty wf-empty-inline">
          <p className="task-desc related-list-empty">
            No templates on this desk.
          </p>
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            + New workflow
          </button>
        </div>
      )}
    </>
  );
}
