"use client";

import { useEffect, useRef, useState } from "react";
import { EntityRef } from "@/components/EntityRef";
import { Modal } from "@/components/Modal";
import { RelatedPanel } from "@/components/RelatedPanel";
import { describeCronPt } from "@/lib/cbmainOps";
import { useScheduleZone } from "@/lib/useScheduleZone";
import { fmtAge, type OpsJobA } from "@/lib/opsJobs";

function lockPageScroll() {
  document.body.style.overflow = "hidden";
  const body = document.querySelector(".app-body");
  if (body instanceof HTMLElement) body.dataset.scrollLock = "1";
}

function unlockPageScroll() {
  document.body.style.overflow = "";
  const body = document.querySelector(".app-body");
  if (body instanceof HTMLElement) delete body.dataset.scrollLock;
}

/**
 * Jobs page detail drawer — list stays scan-only; enable + edit live here.
 * Reuses the shared .drawer chrome so it matches EntityDrawer / Work Items.
 */
export function JobDetailDrawer({
  job,
  busy,
  onClose,
  onEdit,
  onToggle,
  onDelete,
  embedded = false,
}: {
  job: OpsJobA | null;
  busy: boolean;
  onClose: () => void;
  onEdit: (job: OpsJobA) => void;
  onToggle: (job: OpsJobA) => void;
  onDelete: (job: OpsJobA) => void;
  /** Skip chrome — EntityDrawer already owns backdrop / close. */
  embedded?: boolean;
}) {
  const zone = useScheduleZone();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    setConfirmDelete(false);
  }, [job?.name]);

  useEffect(() => {
    if (embedded) return;
    if (!job) {
      unlockPageScroll();
      return;
    }
    lockPageScroll();
    function onKey(e: globalThis.KeyboardEvent) {
      if (e.key === "Escape") onCloseRef.current();
    }
    document.addEventListener("keydown", onKey);
    return () => {
      unlockPageScroll();
      document.removeEventListener("keydown", onKey);
    };
  }, [job, embedded]);

  if (!job) return null;

  const deleteModal = (
    <RoutineDeleteModal
      job={confirmDelete ? job : null}
      busy={busy}
      onClose={() => setConfirmDelete(false)}
      onConfirm={() => {
        setConfirmDelete(false);
        onDelete(job);
      }}
    />
  );

  const when = job.schedule_cron
    ? describeCronPt(job.schedule_cron, zone)
    : job.trigger_mode === "instant"
      ? "event / per unit"
      : "every tick";

  const toolbar = (
          <div className="drawer-toolbar">
            <div className="drawer-toolbar-group">
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => onEdit(job)}
              >
                Edit
              </button>
              <label className="mirror-toggle">
                <input
                  type="checkbox"
                  checked={job.enabled}
                  disabled={busy}
                  onChange={() => onToggle(job)}
                />
                {job.enabled ? "enabled" : "disabled"}
              </label>
            </div>
            <div className="drawer-toolbar-group drawer-toolbar-danger">
              <button
                type="button"
                className="btn btn-bad"
                disabled={busy}
                onClick={() => setConfirmDelete(true)}
              >
                Delete
              </button>
            </div>
          </div>
  );

  const body = (
        <div className="drawer-body">
          <dl className="drawer-dl">
            <div className="drawer-row">
              <dt>Command</dt>
              <dd>
                <pre className="job-drawer-command">
                  {job.command?.trim() || "—"}
                </pre>
              </dd>
            </div>
            <div className="drawer-row">
              <dt>Project</dt>
              <dd>
                <ProjectLink job={job} />
              </dd>
            </div>
            <div className="drawer-row">
              <dt>When</dt>
              <dd>
                <div>{when}</div>
                {job.schedule_cron ? (
                  <div className="mono settings-hint">{job.schedule_cron}</div>
                ) : null}
              </dd>
            </div>
            <div className="drawer-row">
              <dt>Runtime</dt>
              <dd>
                {/* §2: the runtime chip was plain text — the agent that runs
                    this routine is a record, so it opens. */}
                {job.primary_runtime_id ? (
                  <span className={`chip ${job.bound ? "chip-ok" : "chip-warn"}`}>
                    <EntityRef
                      table="agent_runtimes"
                      id={job.primary_runtime_id}
                      label={job.runtime_name || "runtime"}
                      noGlyph
                    />
                    {job.bound ? "" : " · disabled"}
                  </span>
                ) : (
                  <span className="chip chip-warn">unbound</span>
                )}
              </dd>
            </div>
            {job.alt_runtime_id ? (
              <div className="drawer-row">
                <dt>Alt runtime</dt>
                <dd>
                  <span className="chip">
                    <EntityRef
                      table="agent_runtimes"
                      id={job.alt_runtime_id}
                      noGlyph
                    />
                  </span>
                </dd>
              </div>
            ) : null}
            <div className="drawer-row">
              <dt>Last run</dt>
              <dd title={job.last_run_at || ""}>
                {job.last_run_status ? (
                  <>
                    <span className="mono">{job.last_run_status}</span>{" "}
                    <span className="settings-hint">
                      {fmtAge(job.last_run_at)} ago
                    </span>
                  </>
                ) : (
                  "—"
                )}
              </dd>
            </div>
            <div className="drawer-row">
              <dt>Lease</dt>
              <dd>
                {job.lease_ttl_minutes != null
                  ? `${job.lease_ttl_minutes}m`
                  : "—"}
              </dd>
            </div>
            <div className="drawer-row">
              <dt>Timeout</dt>
              <dd>
                {job.timeout_minutes != null ? `${job.timeout_minutes}m` : "—"}
              </dd>
            </div>
            <div className="drawer-row">
              <dt>Concurrency</dt>
              <dd>{job.max_concurrency != null ? job.max_concurrency : "—"}</dd>
            </div>
            {job.work_probe_fn ? (
              <div className="drawer-row">
                <dt>Probe</dt>
                <dd className="mono">{job.work_probe_fn}</dd>
              </div>
            ) : null}
            {job.branch ? (
              <div className="drawer-row">
                <dt>Branch</dt>
                <dd className="mono">{job.branch}</dd>
              </div>
            ) : null}
            {job.prompt ? (
              <div className="drawer-row">
                <dt>Prompt</dt>
                <dd>
                  <pre className="job-drawer-command">{job.prompt}</pre>
                </dd>
              </div>
            ) : null}
          </dl>

          {/*
            §4.2 / §4.4 "Routine" — the occurrence tasks this routine minted
            (the registry resolves them through `tasks.metadata->>'routine_name'`,
            which this PR's migration indexes), their work items, and the
            skills bound to it by `skills.related_job_name`. The drawer had
            none of that before: a routine showed its config and nothing it
            had ever produced.
          */}
          <RelatedPanel table="ops_jobs" id={job.name} />
        </div>
  );

  if (embedded) {
    return (
      <>
        {toolbar}
        {body}
        {deleteModal}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        className="drawer-backdrop open"
        aria-label="Close job drawer"
        onClick={onClose}
      />
      <aside className="drawer open" aria-label={`Job ${job.name}`}>
        <div className="drawer-head">
          <div className="drawer-chrome">
            <span className="drawer-chrome-spacer" aria-hidden="true" />
            <button
              type="button"
              className="btn btn-ghost drawer-close"
              onClick={onClose}
              aria-label="Close drawer"
              title="Close"
            >
              ✕
            </button>
          </div>
          <h2 className="mono">{job.name}</h2>
          <p className="drawer-meta">
            ops.job_definitions · {job.trigger_mode || "scheduled"}
          </p>
          {toolbar}
        </div>
        {body}
      </aside>
      {deleteModal}
    </>
  );
}

export function RoutineDeleteModal({
  job,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  job: OpsJobA | null;
  busy: boolean;
  error?: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal
      open={job != null}
      title={job ? `Delete ${job.name}?` : "Delete?"}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-bad"
            disabled={busy || !job}
            onClick={onConfirm}
          >
            {busy ? "Deleting…" : "Delete"}
          </button>
        </>
      }
    >
      {error ? <div className="error">{error}</div> : null}
      <p style={{ marginTop: 0 }}>
        Permanently removes this routine from{" "}
        <code className="mono">ops.routines</code>. Matching{" "}
        <code className="mono">job_runs</code> are dropped. Tasks that pointed
        at it keep living with <code className="mono">job_name</code> cleared.
        Disable is the non-destructive retire.
      </p>
      {job?.enabled ? (
        <p style={{ marginBottom: 0 }}>
          This routine is currently <strong>enabled</strong>.
        </p>
      ) : null}
    </Modal>
  );
}

/** The desk this routine belongs to. Was a bespoke role="button" chip; it is
 * now an `EntityRef`, so cmd-click opens the desk in a new tab like every
 * other record reference (§4.1). */
function ProjectLink({ job }: { job: OpsJobA }) {
  if (!job.project_id) {
    return <span className="settings-hint">—</span>;
  }
  return (
    <span className="entity-chip entity-chip-open" title={job.project_id}>
      <span className="etype">{job.project_kind || "project"}</span>
      <EntityRef
        table="projects"
        id={job.project_id}
        label={job.project_name || undefined}
        noGlyph
      />
    </span>
  );
}
