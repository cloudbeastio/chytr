"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { EntityRef } from "@/components/EntityRef";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { DataTable } from "@/components/ui/DataTable";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet } from "@/lib/api/client";
import {
  WORKFLOWS_CHANGED_EVENT,
  workflowCreateDrawerId,
} from "@/lib/workflowSetup";
import type { WorkflowTemplateListRow } from "@/lib/workflows";

type StatusFilter = "all" | "active" | "draft" | "paused";

const COLUMNS = [
  { key: "name", label: "Name" },
  { key: "status", label: "Status" },
  { key: "desk", label: "Desk" },
  { key: "steps", label: "Steps" },
  { key: "filter", label: "Filter" },
  { key: "actions", label: "" },
];

export function WorkflowsSettings() {
  const drawer = useEntityDrawerOptional();
  const [templates, setTemplates] = useState<WorkflowTemplateListRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");

  const load = useCallback(async () => {
    setError(null);
    try {
      const wf = await apiGet<{ templates: WorkflowTemplateListRow[] }>(
        "/cockpit/api/workflows",
      );
      setTemplates(wf.templates ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    function onChanged() {
      void load();
    }
    window.addEventListener(WORKFLOWS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(WORKFLOWS_CHANGED_EVENT, onChanged);
  }, [load]);

  // T####### §4.2 — a RelatedPanel "View all" lands here with ?rel=<host>:<id>:<edge>.
  const relFilter = useRelFilter("workflows");
  const { filterRows: relFilterRows } = relFilter;

  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return relFilterRows(templates, (t) => t.id).filter((t) => {
      if (status !== "all" && (t.status || "") !== status) return false;
      if (!needle) return true;
      const hay = [t.name, t.slug, t.project_name, t.project_slug, t.status]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(needle);
    });
  }, [templates, q, status, relFilterRows]);

  function openTemplate(id: string) {
    drawer?.openEntity("workflows", id);
  }

  function openCreate() {
    drawer?.openEntity("workflows", workflowCreateDrawerId());
  }

  const empty =
    templates.length === 0 ? (
      <div className="wf-empty">
        <p>No workflows yet. Name + desk + a starter — save as draft.</p>
        <button type="button" className="btn btn-primary" onClick={openCreate}>
          + New workflow
        </button>
      </div>
    ) : (
      "No templates match."
    );

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Workflows</h1>
          <p>
            Matching activity INSERT mints one todo (ids already in the
            body). Same wake as Routines: desk pickup claims it and runs the
            step command. Name opens the drawer. + New is create.
          </p>
        </div>
        <div className="actions">
          <button type="button" className="btn" onClick={() => void load()}>
            Refresh
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={openCreate}
          >
            + New workflow
          </button>
        </div>
      </div>

      {error ? <div className="error">{error}</div> : null}

      <section className="settings-card jobs-filters">
        <label className="field">
          <span>Search</span>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="name, slug, desk"
          />
        </label>
        <label className="field">
          <span>Status</span>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value as StatusFilter)}
          >
            <option value="all">all</option>
            <option value="active">active</option>
            <option value="draft">draft</option>
            <option value="paused">paused</option>
          </select>
        </label>
      </section>

      <RelFilterBanner state={relFilter} shown={visible.length} noun="Workflows" />

      <section className="settings-card">
        <DataTable columns={COLUMNS} empty={empty}>
          {visible.length === 0
            ? undefined
            : visible.map((t) => (
                <tr
                  key={t.id}
                  className="row-clickable"
                  onClick={() => openTemplate(t.id)}
                >
                  <td onClick={(e) => e.stopPropagation()}>
                    {/* §2 "template not linked": the name was a button, so
                        cmd-click could not open it in its own tab. */}
                    <EntityRef
                      table="workflows"
                      id={t.id}
                      label={t.name || t.slug || undefined}
                      noGlyph
                    />
                  </td>
                  <td>
                    <span className="chip">
                      {t.status || "—"}
                      {t.enabled ? "" : " · off"}
                    </span>
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    {/* §2: the desk was plain text. */}
                    {t.project_id ? (
                      <EntityRef
                        table="projects"
                        id={t.project_id}
                        label={t.project_name || t.project_slug || undefined}
                        noGlyph
                      />
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>{t.step_count != null ? t.step_count : "—"}</td>
                  <td>{t.has_filter ? "filter" : "—"}</td>
                  <td className="td-actions">
                    <RowActions
                      primaryLabel="Edit"
                      onPrimary={() => openTemplate(t.id)}
                    />
                  </td>
                </tr>
              ))}
        </DataTable>
      </section>
    </>
  );
}
