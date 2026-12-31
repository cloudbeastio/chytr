"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { EntityRef } from "@/components/EntityRef";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { JobDefinitionForm } from "@/components/settings/JobDefinitionForm";
import { RoutineDeleteModal } from "@/components/settings/JobDetailDrawer";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet, apiSend } from "@/lib/api/client";
import { describeCronPt } from "@/lib/cbmainOps";
import { useScheduleZone } from "@/lib/useScheduleZone";
import {
  fmtAge,
  notifyOpsJobsChanged,
  OPS_JOBS_CHANGED_EVENT,
  type OpsJobA,
  type OpsJobsData,
  type OpsJobUpsertInput,
} from "@/lib/opsJobs";

type StateFilter = "all" | "enabled" | "disabled" | "unbound";
type TriggerFilter = "all" | "scheduled" | "instant";

const JOB_COLS = [
  { key: "name", label: "Name" },
  { key: "state", label: "State" },
  { key: "runtime", label: "Runtime" },
  { key: "when", label: "Schedule" },
  { key: "last", label: "Last run" },
  { key: "project", label: "Project" },
  { key: "command", label: "Command" },
  { key: "actions", label: "" },
];

function jobWhen(job: OpsJobA, zone: string | null): string {
  if (job.schedule_cron) return describeCronPt(job.schedule_cron, zone);
  if (job.trigger_mode === "instant") return "event / per unit";
  return "every tick";
}

function jobStateChip(job: OpsJobA): { label: string; cls: string } {
  if (!job.enabled) return { label: "off", cls: "chip-off" };
  if (!job.primary_runtime_id) return { label: "unbound", cls: "chip-warn" };
  if (!job.bound) return { label: "runtime off", cls: "chip-warn" };
  return { label: "on", cls: "chip-ok" };
}

function lastRunChip(status: string | null): string {
  if (!status) return "chip-off";
  const s = status.toLowerCase();
  if (s === "success" || s === "succeeded" || s === "ok" || s === "completed") {
    return "chip-ok";
  }
  if (s.includes("fail") || s.includes("error") || s === "cancelled") {
    return "chip-crit";
  }
  return "chip-warn";
}

export function JobsSettings() {
  const drawer = useEntityDrawerOptional();
  const zone = useScheduleZone();
  const [data, setData] = useState<OpsJobsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [jobForm, setJobForm] = useState<{ job: OpsJobA | null } | null>(null);
  const [deleteJob, setDeleteJob] = useState<OpsJobA | null>(null);
  const [q, setQ] = useState("");
  const [runtimeId, setRuntimeId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [state, setState] = useState<StateFilter>("all");
  const [trigger, setTrigger] = useState<TriggerFilter>("all");

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{ jobs: OpsJobsData }>("/cockpit/api/ops/jobs");
      setData(res.jobs);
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
    window.addEventListener(OPS_JOBS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(OPS_JOBS_CHANGED_EVENT, onChanged);
  }, [load]);

  const post = useCallback(
    async (body: unknown, okMsg: string) => {
      setBusy(true);
      setError(null);
      setOk(null);
      try {
        await apiSend("/cockpit/api/ops/jobs", "POST", body);
        setOk(okMsg);
        await load();
        return true;
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [load],
  );

  async function submitJobDefinition(input: OpsJobUpsertInput) {
    const creating = !jobForm?.job;
    await post(
      { action: "upsert", ...input },
      creating
        ? `Job "${input.name}" created — DISABLED. Check its runtime binding below, then enable it.`
        : `Job "${input.name}" saved.`,
    );
    setJobForm(null);
  }

  function toggleA(job: OpsJobA) {
    const next = !job.enabled;
    void post(
      { plane: "A", name: job.name, enabled: next },
      `${job.name} ${next ? "enabled" : "disabled"}`,
    );
  }

  function deleteA(job: OpsJobA) {
    void (async () => {
      const ok = await post(
        { action: "delete", name: job.name },
        `${job.name} deleted`,
      );
      if (!ok) return;
      setDeleteJob(null);
      drawer?.close();
      notifyOpsJobsChanged();
    })();
  }

  const jobs = data?.plane_a ?? [];

  // T####### §4.2 — a RelatedPanel "View all" lands here with ?rel=<host>:<id>:<edge>.
  const relFilter = useRelFilter("ops_jobs");
  const { filterRows: relFilterRows } = relFilter;

  const runtimeOpts = useMemo(() => {
    const m = new Map<string, string>();
    for (const j of jobs) {
      if (j.primary_runtime_id) {
        m.set(j.primary_runtime_id, j.runtime_name || j.primary_runtime_id.slice(0, 8));
      }
    }
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [jobs]);

  const projectOpts = useMemo(() => {
    const m = new Map<string, string>();
    for (const j of jobs) {
      if (j.project_id) m.set(j.project_id, j.project_name || j.project_id.slice(0, 8));
    }
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [jobs]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    // ops jobs are keyed by `name`, not a uuid — in the reader's spec too.
    return relFilterRows(jobs, (j) => j.name).filter((j) => {
      if (state === "enabled" && !j.enabled) return false;
      if (state === "disabled" && j.enabled) return false;
      if (state === "unbound" && j.primary_runtime_id) return false;
      if (runtimeId === "unbound") {
        if (j.primary_runtime_id) return false;
      } else if (runtimeId && j.primary_runtime_id !== runtimeId) {
        return false;
      }
      if (projectId === "none") {
        if (j.project_id) return false;
      } else if (projectId && j.project_id !== projectId) {
        return false;
      }
      if (trigger !== "all" && (j.trigger_mode || "scheduled") !== trigger) {
        return false;
      }
      if (!needle) return true;
      const hay = [
        j.name,
        j.command,
        j.runtime_name,
        j.project_name,
        j.schedule_cron,
        j.trigger_mode,
        j.last_run_status,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(needle);
    });
  }, [jobs, q, runtimeId, projectId, state, trigger, relFilterRows]);

  function openJob(job: OpsJobA) {
    drawer?.openEntity("ops_jobs", job.name);
  }

  if (!data) {
    return (
      <>
        <div className="panel-head">
          <div>
            <h1>Routines</h1>
          </div>
        </div>
        {error ? <div className="error">{error}</div> : <div className="empty">Loading…</div>}
      </>
    );
  }

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Routines</h1>
          <p>
            Tick + enabled mints a todo;{" "}
            <code className="mono">desk-pickup-*</code> claims it. Skill{" "}
            <code className="mono">routines-tasks</code>. Tap a name to open.
            {" "}
            <Link href="/queue">Queues</Link>.
          </p>
        </div>
        <div className="actions">
          <button type="button" className="btn" disabled={busy} onClick={() => void load()}>
            Refresh
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => setJobForm({ job: null })}
          >
            + New routine
          </button>
        </div>
      </div>

      {error ? <div className="error">{error}</div> : null}
      {ok ? <div className="flash-ok">{ok}</div> : null}

      <JobDefinitionForm
        open={jobForm !== null}
        editing={jobForm?.job ?? null}
        busy={busy}
        onClose={() => setJobForm(null)}
        onSubmit={(input) => void submitJobDefinition(input)}
      />

      <RoutineDeleteModal
        job={deleteJob}
        busy={busy}
        error={deleteJob ? error : null}
        onClose={() => setDeleteJob(null)}
        onConfirm={() => {
          if (deleteJob) deleteA(deleteJob);
        }}
      />

      <section className="settings-card jobs-filters">
        <div className="jobs-filter-row">
          <div className="form-field jobs-search">
            <label htmlFor="aj-q">Search</label>
            <input
              id="aj-q"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="name, command, runtime, project…"
            />
          </div>
          <div className="form-field">
            <label htmlFor="aj-runtime">Runtime</label>
            <select
              id="aj-runtime"
              value={runtimeId}
              onChange={(e) => setRuntimeId(e.target.value)}
            >
              <option value="">All runtimes</option>
              <option value="unbound">Unbound</option>
              {runtimeOpts.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="aj-project">Project</label>
            <select
              id="aj-project"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            >
              <option value="">All projects</option>
              <option value="none">No project</option>
              {projectOpts.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="jobs-chips" role="list">
          {(["all", "enabled", "disabled", "unbound"] as const).map((s) => (
            <button
              key={s}
              type="button"
              role="listitem"
              className={`chip knowledge-chip ${state === s ? "chip-ok" : ""}`}
              onClick={() => setState(s)}
            >
              {s}
              {s === "all" ? ` (${jobs.length})` : ""}
            </button>
          ))}
          <span className="settings-hint" style={{ marginLeft: 8 }}>
            trigger
          </span>
          {(["all", "scheduled", "instant"] as const).map((s) => (
            <button
              key={s}
              type="button"
              role="listitem"
              className={`chip knowledge-chip ${trigger === s ? "chip-ok" : ""}`}
              onClick={() => setTrigger(s)}
            >
              {s === "all" ? "any trigger" : s}
            </button>
          ))}
        </div>
        <p className="settings-hint">
          Showing {shown.length} of {jobs.length}. A disabled or unbound job
          doesn&rsquo;t dispatch. New jobs start disabled.
        </p>
      </section>

      <RelFilterBanner state={relFilter} shown={shown.length} noun="Routines" />

      <section className="settings-card">
        <DataTable columns={JOB_COLS} empty="No jobs match.">
          {shown.length === 0
            ? null
            : shown.map((j) => {
                const command = j.command?.trim() || "—";
                const state = jobStateChip(j);
                const trigger = j.trigger_mode || "scheduled";
                return (
                  <tr
                    key={j.name}
                    className="row-clickable"
                    onClick={() => openJob(j)}
                  >
                    <td>
                      <NameButton onOpen={() => openJob(j)} title={j.name}>
                        {j.name}
                      </NameButton>
                    </td>
                    <td>
                      <span className={`chip ${state.cls}`}>{state.label}</span>
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      {/* §2: the runtime chip was plain text in this column. */}
                      {j.primary_runtime_id ? (
                        <span
                          className={`chip ${j.bound ? "chip-ok" : "chip-warn"}`}
                        >
                          <EntityRef
                            table="agent_runtimes"
                            id={j.primary_runtime_id}
                            label={j.runtime_name || "runtime"}
                            noGlyph
                          />
                          {j.bound ? "" : " · off"}
                        </span>
                      ) : (
                        <span className="chip chip-warn">unbound</span>
                      )}
                    </td>
                    <td title={j.schedule_cron || trigger}>
                      <span className="chip">{trigger}</span>{" "}
                      <span className="settings-hint">{jobWhen(j, zone)}</span>
                    </td>
                    <td title={j.last_run_at || ""}>
                      {j.last_run_status ? (
                        <>
                          <span className={`chip ${lastRunChip(j.last_run_status)}`}>
                            {j.last_run_status}
                          </span>{" "}
                          <span className="settings-hint">
                            {fmtAge(j.last_run_at)} ago
                          </span>
                        </>
                      ) : (
                        <span className="settings-hint">no runs</span>
                      )}
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <ProjectPill job={j} />
                    </td>
                    <td className="jobs-card-command mono" title={command}>
                      {command}
                    </td>
                    <td className="td-actions">
                      <RowActions
                        primaryLabel="Open"
                        onPrimary={() => openJob(j)}
                        more={[
                          {
                            label: j.enabled ? "Disable" : "Enable",
                            onClick: () => toggleA(j),
                          },
                          {
                            label: "Edit",
                            onClick: () => setJobForm({ job: j }),
                          },
                          {
                            label: "Delete",
                            danger: true,
                            onClick: () => setDeleteJob(j),
                          },
                        ]}
                      />
                    </td>
                  </tr>
                );
              })}
        </DataTable>
      </section>
    </>
  );
}

/** The routine's desk. An `EntityRef` rather than a bespoke role="button"
 * chip, so cmd-click opens the desk in a new tab (§4.1). */
function ProjectPill({ job }: { job: OpsJobA }) {
  if (!job.project_id) {
    return <span className="settings-hint">no project</span>;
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
