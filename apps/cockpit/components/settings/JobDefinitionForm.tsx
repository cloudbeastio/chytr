"use client";

import { useEffect, useState } from "react";
import { EntitySelect } from "@/components/EntitySelect";
import { Modal } from "@/components/Modal";
import { apiGet } from "@/lib/api/client";
import type { AgentRuntime } from "@/lib/cbmain";
import { OPS_TRIGGER_MODES, type OpsJobA, type OpsJobUpsertInput } from "@/lib/opsJobs";

/**
 * Create / edit one `ops.job_definitions` row (the operator, 2026-08-10: *"we also need
 * a simple way for me to create job definitions for agent runtimes."*).
 *
 * Standing up an agent-fleet job previously had no path but a hand-written SQL
 * INSERT — which is why `cockpit-agent-runtime` documents the procedure in
 * prose: nothing executed it. This is that procedure as a form.
 *
 * Three things it deliberately does NOT do:
 *
 *  - **It does not enable the job.** A new definition is created disabled by the
 *    RPC and this form says so; the operator flips it on with the toggle in the
 *    table below, having first seen the row render with its runtime binding
 *    resolved. Standing up a job and firing it are two decisions, and the
 *    master tick would otherwise pick it up on the next in-window fire.
 *  - **It does not re-derive the RPC's rules.** `ops_job_upsert` owns the
 *    vocabulary and refuses with sentences ("schedule_cron is required when
 *    trigger_mode = scheduled — without it the job is never due and fires
 *    silently never"); those are surfaced verbatim. The only client-side gate is
 *    the submit button, on the two fields with no sensible default.
 *  - **It does not offer a delete.** Delete lives on the Routines list `…`
 *    menu and the routine drawer. This form is create/edit only.
 */

const BLANK: OpsJobUpsertInput = {
  name: "",
  command: "",
  schedule_cron: "",
  primary_runtime_id: null,
  project_id: null,
  trigger_mode: "scheduled",
  work_probe_fn: "",
  prompt: "",
  branch: "main",
  lease_ttl_minutes: 30,
  timeout_minutes: 60,
  max_concurrency: 1,
  task_defaults: { human_approval_to_close: false },
};

export function JobDefinitionForm({
  open,
  editing,
  busy,
  onClose,
  onSubmit,
}: {
  open: boolean;
  /** The row being edited, or null for a new definition. */
  editing: OpsJobA | null;
  busy: boolean;
  onClose: () => void;
  onSubmit: (input: OpsJobUpsertInput) => void;
}) {
  const [form, setForm] = useState<OpsJobUpsertInput>(BLANK);
  const [runtimes, setRuntimes] = useState<AgentRuntime[]>([]);
  const [advanced, setAdvanced] = useState(false);

  useEffect(() => {
    if (!open) return;
    setAdvanced(false);
    // Prefill from ops_jobs_list, with command/trigger filled from
    // ops_job_runtime_binds when the list RPC still omits them.
    setForm(
      editing
        ? {
            ...BLANK,
            name: editing.name,
            command: editing.command || "",
            schedule_cron: editing.schedule_cron || "",
            primary_runtime_id: editing.primary_runtime_id,
            project_id: editing.project_id,
            trigger_mode: editing.trigger_mode || "scheduled",
            prompt: editing.prompt || "",
            branch: editing.branch || "main",
            work_probe_fn: editing.work_probe_fn || "",
            lease_ttl_minutes: editing.lease_ttl_minutes ?? 30,
            timeout_minutes: editing.timeout_minutes ?? 60,
            max_concurrency: editing.max_concurrency ?? 1,
            task_defaults: editing.task_defaults ?? {
              human_approval_to_close: false,
            },
          }
        : BLANK,
    );
  }, [open, editing]);

  useEffect(() => {
    if (!open) return;
    void (async () => {
      try {
        // `?all=1` — include DISABLED runtimes. The default list filters them
        // out, which would silently hide a runtime the operator is standing up
        // alongside its job; binding to it is legitimate (the job just will not
        // dispatch until the runtime is enabled), and the option says so.
        const res = await apiGet<{ runtimes: AgentRuntime[] }>(
          "/cockpit/api/runtimes?all=1",
        );
        setRuntimes(res.runtimes || []);
      } catch {
        // A failed runtime list must not block the form — a job can be created
        // unbound and bound afterwards, which is the documented order anyway.
        setRuntimes([]);
      }
    })();
  }, [open]);

  const set = <K extends keyof OpsJobUpsertInput>(k: K, v: OpsJobUpsertInput[K]) =>
    setForm((prev) => ({ ...prev, [k]: v }));

  const canSubmit =
    Boolean(form.name?.trim()) && Boolean(form.command?.trim()) && !busy;

  return (
    <Modal
      open={open}
      size="wide"
      title={editing ? `Edit routine — ${editing.name}` : "New routine"}
      onClose={() => !busy && onClose()}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canSubmit}
            onClick={() => onSubmit(form)}
          >
            {busy ? "Saving…" : editing ? "Save routine" : "Create routine (disabled)"}
          </button>
        </>
      }
    >
      <p className="settings-hint">
        {editing ? (
          <>
            Editing overwrites the fields below. <strong>Enabled is untouched</strong> —
            use the table&rsquo;s toggle for that.
            {!editing.command ? (
              <>
                {" "}
                Command/prompt/branch were not on this list payload — re-enter them
                or they will overwrite what is stored.
              </>
            ) : null}
          </>
        ) : (
          <>
            The job is created <strong>disabled</strong>. Check its runtime binding in
            the table, then enable it there — the master tick would otherwise pick it
            up on the next in-window fire.
          </>
        )}
      </p>

      <div className="form-field">
        <label htmlFor="jd-name">Name *</label>
        <input
          id="jd-name"
          type="text"
          value={form.name}
          disabled={busy || Boolean(editing)}
          placeholder="e.g. cockpit-builder-drain"
          onChange={(e) => set("name", e.target.value)}
        />
        <p className="settings-hint">
          Lowercase slug. It is the primary key <em>and</em> the dispatch key —
          renaming means creating a new job.
        </p>
      </div>

      <div className="form-field">
        <label htmlFor="jd-command">Command *</label>
        <textarea
          id="jd-command"
          className="jd-command"
          rows={8}
          spellCheck={false}
          value={form.command}
          disabled={busy}
          placeholder="e.g. /heartbeat or /build"
          onChange={(e) => set("command", e.target.value)}
        />
        <p className="settings-hint">
          What the runtime actually runs. The job name is <em>not</em> the command.
          Long commands wrap here — scroll if needed.
        </p>
      </div>

      <div className="form-field">
        <label htmlFor="jd-trigger">Trigger mode</label>
        <select
          id="jd-trigger"
          value={form.trigger_mode}
          disabled={busy}
          onChange={(e) => set("trigger_mode", e.target.value)}
        >
          {OPS_TRIGGER_MODES.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </div>

      <div className="form-field">
        <label htmlFor="jd-cron">
          Schedule (cron){form.trigger_mode === "scheduled" ? " *" : ""}
        </label>
        <input
          id="jd-cron"
          type="text"
          value={form.schedule_cron ?? ""}
          disabled={busy}
          placeholder="e.g. 0 14 * * 1-5"
          onChange={(e) => set("schedule_cron", e.target.value)}
        />
        <p className="settings-hint">
          {form.trigger_mode === "scheduled"
            ? "Required for a scheduled job — without it the job is never due and fires silently never."
            : "Optional for an instant job; it fires on its trigger, not the clock."}
        </p>
      </div>

      <div className="form-field">
        <label htmlFor="jd-runtime">Primary runtime</label>
        <select
          id="jd-runtime"
          value={form.primary_runtime_id ?? ""}
          disabled={busy}
          onChange={(e) => set("primary_runtime_id", e.target.value || null)}
        >
          <option value="">— unbound —</option>
          {runtimes.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name} ({r.runtime})
              {r.enabled === false ? " — runtime disabled" : ""}
            </option>
          ))}
        </select>
        <p className="settings-hint">
          An unbound job never dispatches, and neither does one bound to a
          disabled runtime. Either can be fixed after creation.
        </p>
      </div>

      <div className="form-field">
        <EntitySelect
          label="Project"
          table="projects"
          valueKey="id"
          value={form.project_id ?? ""}
          disabled={busy}
          inputId="jd-project"
          onChange={(v) => set("project_id", v || null)}
          hint="Occurrence tasks this routine mints are filed under this desk."
        />
      </div>

      <div className="form-field">
        <label htmlFor="jd-hatc">
          <input
            id="jd-hatc"
            type="checkbox"
            checked={Boolean(form.task_defaults?.human_approval_to_close)}
            disabled={busy}
            onChange={(e) =>
              set("task_defaults", {
                ...(form.task_defaults ?? {}),
                human_approval_to_close: e.target.checked,
              })
            }
          />{" "}
          Human review to close (copied onto each minted task)
        </label>
      </div>

      <button
        type="button"
        className="btn btn-tiny"
        onClick={() => setAdvanced((v) => !v)}
        style={{ margin: "0.25rem 0 0.75rem" }}
      >
        {advanced ? "Hide advanced" : "Advanced…"}
      </button>

      {advanced ? (
        <>
          <div className="form-field">
            <label htmlFor="jd-prompt">Prompt</label>
            <textarea
              id="jd-prompt"
              rows={3}
              value={form.prompt ?? ""}
              disabled={busy}
              placeholder="Optional extra instruction passed with the command"
              onChange={(e) => set("prompt", e.target.value)}
            />
          </div>

          <div className="form-field">
            <label htmlFor="jd-branch">Branch</label>
            <input
              id="jd-branch"
              type="text"
              value={form.branch ?? ""}
              disabled={busy}
              placeholder="main"
              onChange={(e) => set("branch", e.target.value)}
            />
          </div>

          <div className="form-field">
            <label htmlFor="jd-probe">Work probe function</label>
            <input
              id="jd-probe"
              type="text"
              value={form.work_probe_fn ?? ""}
              disabled={busy}
              placeholder="ops_probe_something"
              onChange={(e) => set("work_probe_fn", e.target.value)}
            />
            <p className="settings-hint">
              Must match <code>ops_probe_[a-z0-9_]+</code>. The tick calls it to ask
              whether there is real work before waking a runtime.
            </p>
          </div>

          <div className="form-field">
            <label htmlFor="jd-lease">Lease TTL (minutes)</label>
            <input
              id="jd-lease"
              type="number"
              min={1}
              value={form.lease_ttl_minutes ?? 30}
              disabled={busy}
              onChange={(e) => set("lease_ttl_minutes", Number(e.target.value))}
            />
          </div>

          <div className="form-field">
            <label htmlFor="jd-timeout">Timeout (minutes)</label>
            <input
              id="jd-timeout"
              type="number"
              min={1}
              value={form.timeout_minutes ?? 60}
              disabled={busy}
              onChange={(e) => set("timeout_minutes", Number(e.target.value))}
            />
          </div>

          <div className="form-field">
            <label htmlFor="jd-conc">Max concurrency</label>
            <input
              id="jd-conc"
              type="number"
              min={1}
              value={form.max_concurrency ?? 1}
              disabled={busy}
              onChange={(e) => set("max_concurrency", Number(e.target.value))}
            />
          </div>
        </>
      ) : null}
    </Modal>
  );
}
