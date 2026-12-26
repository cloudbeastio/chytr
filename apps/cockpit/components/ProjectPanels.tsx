"use client";

import { useCallback, useEffect, useState } from "react";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { EntityRef } from "@/components/EntityRef";
import { RelatedPanel } from "@/components/RelatedPanel";
import { ProjectPanelDeskTools } from "@/components/desk/clientProjectSections";
import { ProjectEditForm } from "@/components/ProjectEditForm";
import { apiGet, apiSend } from "@/lib/api/client";
import {
  PROJECT_PARTY_FIELDS,
  PROJECT_TYPE_LABELS,
  type ProjectDetail,
  type ProjectType,
} from "@/lib/projects";
import type { RelatedWork } from "@/lib/relatedWork";

/**
 * Desk (project) drawer body.
 *
 * **The two-level tab strip is retired (T#######, bounce #3).** The §6 DO list
 * said to retire it and the operator rejected keeping it, so the body is now one
 * scrolling column, which is also what §4.2 asks of every drawer: "flat cards
 * with a muted uppercase label and a count pill, not tabs… no nested tab
 * strips."
 *
 * What was in the 20 tabs went to one of two places, and nothing was deleted:
 *
 * 1. **Related records → `RelatedPanel`.** The Activity, Comments, Accounts,
 *    Deals and Campaign tabs were lists of records this desk is related to.
 *    Every one of those edges is in the relation registry, so the shared panel
 *    renders them in the same group order as every other record type. The
 *    three-party rows (sold-to / end customer / bill-to) move up into the
 *    header `<dl>`, because on those two columns EMPTY IS A CLAIM — "same as
 *    sold-to" — which a related-list row cannot say.
 *
 * 2. **Desk tooling → the "Desk tools" block below the panel.** Scratch,
 *    Memory, Goals, Notes, the work triage (Now/Done/Next), Scheduled
 *    templates, the workflow-template editor, Agents & routing, Approvals,
 *    Cases, Health, Close out and Cleanup are TOOLS, not related-record lists:
 *    they have no registry edge, and several carry actions. They are now
 *    collapsible cards, reachable in one click from the same drawer, in both
 *    UIs. Each card mounts its children only when open, so opening a desk
 *    still costs the one detail fetch it always did rather than a request per
 *    panel.
 *
 * Pulse chips stay at the top (§G.1). Scheduled templates still never appear
 * in Now/Done/Next (F3). Every record name is an `EntityRef`, never plain
 * text, a generic list link, or a uuid (§2).
 */

export function ProjectPanels({
  projectId,
  editing,
  onSaved,
  work = null,
}: {
  projectId: string;
  editing: boolean;
  onSaved: () => void;
  /** Open comments (and other related work) from the entity payload. */
  work?: RelatedWork | null;
}) {
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      setDetail(await apiGet<ProjectDetail>(`/cockpit/api/projects/${projectId}`));
    } catch (e) {
      setDetail(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);
  // T#######: refetch in place when the enclosing drawer's Refresh is clicked.
  useOnDrawerRefresh(() => load(true));

  if (loading && !detail) return <p className="task-desc">Loading project detail…</p>;
  if (error) return <div className="error">{error}</div>;
  if (!detail) return null;

  const { related, project } = detail;
  const pulse = detail.pulse ?? null;

  if (editing) {
    return (
      <ProjectEditForm
        projectId={projectId}
        project={project}
        onSaved={() => {
          void load();
          onSaved();
        }}
      />
    );
  }

  const parentObj =
    project.parent && typeof project.parent === "object"
      ? (project.parent as { id?: string; name?: string | null; slug?: string | null })
      : null;
  const parentName =
    parentObj?.name ||
    parentObj?.slug ||
    (typeof project.parent_id === "string" ? project.parent_id : null);
  const projectType =
    typeof project.project_type === "string" ? project.project_type : null;
  const projectDomain =
    typeof project.domain === "string" ? project.domain : null;
  const ownerId =
    typeof project.owner_user_id === "string" ? project.owner_user_id : null;

  return (
    <section className="drawer-section project-panels">
      {pulse ? (
        <div className="project-pulse-chips" aria-label="Project pulse">
          <span
            className={`chip ${pulse.live_work_items > 0 ? "chip-shared" : ""}`}
            title="Live work items (pending|claimed|running)"
          >
            Live {pulse.live_work_items}
          </span>
          <span
            className={`chip ${pulse.stuck_tasks > 0 ? "chip-warn" : ""}`}
            title="Stuck tasks"
          >
            Stuck {pulse.stuck_tasks}
          </span>
          <span className="chip" title="Next (backlog|todo, excl. scheduled+workflow)">
            Next {pulse.next_tasks}
          </span>
          <span
            className={`chip ${pulse.route_ok ? "chip-ok" : "chip-warn"}`}
            title={pulse.route_detail || "dispatch route"}
          >
            {pulse.route_ok ? "Route ok" : "Route"}
          </span>
          {pulse.last_success_at ? (
            <span
              className="chip"
              title={`Last success ${pulse.last_success_at}`}
            >
              Last{" "}
              {new Date(pulse.last_success_at).toLocaleDateString()}
            </span>
          ) : null}
        </div>
      ) : null}

      <dl className="drawer-dl project-org-meta">
        {parentName ? (
          <div className="drawer-row">
            <dt>Parent</dt>
            <dd>
              {parentObj?.id ? (
                <EntityRef table="projects" id={parentObj.id} label={parentName} />
              ) : (
                parentName
              )}
            </dd>
          </div>
        ) : null}
        {projectType ? (
          <div className="drawer-row">
            <dt>Type</dt>
            <dd>
              {PROJECT_TYPE_LABELS[projectType as ProjectType] || projectType}
            </dd>
          </div>
        ) : null}
        {projectDomain ? (
          <div className="drawer-row">
            <dt>Domain</dt>
            <dd>{projectDomain}</dd>
          </div>
        ) : null}
        <div className="drawer-row">
          <dt>Owner</dt>
          <dd>
            {/* §2: this was a raw uuid in a <code>. The users table has a
                drawer body, so the owner is a record reference like any
                other — `EntityRef` resolves the name it can and degrades to
                "User 1a2b3c4d" rather than the full uuid. */}
            {ownerId ? <EntityRef table="users" id={ownerId} /> : "—"}
            <ProjectOwnerReassign
              projectId={projectId}
              currentOwnerId={ownerId}
              onDone={() => void load()}
            />
          </dd>
        </div>

        {/*
          The three-party view (party-roles Phase 1b): who contracted us, who
          the work is for, who pays. It sits in the header rather than in the
          Related panel because on these two columns EMPTY IS A CLAIM — "same
          as sold-to" — and a related-list that simply omits an unset party
          cannot say that. An unset party and an unknown party would look
          identical, and only one of them is true.
        */}
        <div className="drawer-row">
          <dt>Sold-to</dt>
          <dd>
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
          </dd>
        </div>
        {PROJECT_PARTY_FIELDS.map((field) => {
          const raw = project[field];
          const id = typeof raw === "string" && raw ? raw : null;
          const label =
            field === "end_customer_account_id" ? "End customer" : "Bill-to";
          return (
            <div className="drawer-row" key={field}>
              <dt>{label}</dt>
              <dd>
                {id ? (
                  <EntityRef table="accounts" id={id} noGlyph />
                ) : (
                  <span className="hint">same as sold-to</span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>

      {/*
        §4.2 — "Belongs to", then the fixed Work · People & orgs · Commercial ·
        Automation · History groups, rendered from the one relation registry.
        This is where the desk's Activity, Comments, Accounts, Deals and
        Campaign tabs went.
      */}
      <RelatedPanel table="projects" id={projectId} />

      <ProjectPanelDeskTools
        projectId={projectId}
        detail={detail}
        onSaved={onSaved}
        reload={() => void load()}
      />
    </section>
  );
}

/**
 * Admin-only owner reassignment (DoD-W1-UI-007). Non-admins get 403 from the
 * RPC; the control stays visible so the path is discoverable — the error is
 * the gate, matching ops Jobs.
 */
export function ProjectOwnerReassign({
  projectId,
  currentOwnerId,
  onDone,
}: {
  projectId: string;
  currentOwnerId: string | null;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [nextOwner, setNextOwner] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/projects/${projectId}/owner`, "POST", {
        owner_user_id: nextOwner.trim(),
      });
      setOpen(false);
      setNextOwner("");
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <>
        {" "}
        <button
          type="button"
          className="btn"
          style={{ marginLeft: 8 }}
          onClick={() => setOpen(true)}
        >
          Reassign owner
        </button>
      </>
    );
  }

  return (
    <form
      onSubmit={submit}
      style={{ display: "inline-flex", gap: 8, marginLeft: 8, flexWrap: "wrap" }}
    >
      <input
        type="text"
        value={nextOwner}
        onChange={(e) => setNextOwner(e.target.value)}
        placeholder="owner user uuid"
        aria-label="New owner user id"
        required
        style={{ minWidth: 240 }}
      />
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? "Saving…" : "Save owner"}
      </button>
      <button
        type="button"
        className="btn"
        disabled={busy}
        onClick={() => {
          setOpen(false);
          setError(null);
          setNextOwner(currentOwnerId || "");
        }}
      >
        Cancel
      </button>
      {error ? <span className="error">{error}</span> : null}
    </form>
  );
}
