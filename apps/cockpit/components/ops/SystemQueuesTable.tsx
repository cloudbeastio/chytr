"use client";

import { useMemo, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { fmtAge, fmtSecondsAge, type OpsJobB } from "@/lib/opsJobs";

const QUEUE_COLS = [
  { key: "name", label: "Cron job" },
  { key: "schedule", label: "Schedule" },
  { key: "command", label: "Command" },
  { key: "queue", label: "Queue" },
  { key: "last", label: "Last run" },
  { key: "success", label: "Last success" },
  { key: "state", label: "State" },
  { key: "actions", label: "" },
];

/** Plane B — pg_cron workers + pgmq backlog. Queues page only. */
export function SystemQueuesTable({
  jobs,
  busy,
  onToggle,
}: {
  jobs: OpsJobB[];
  busy: boolean;
  onToggle: (job: OpsJobB) => void;
}) {
  const drawer = useEntityDrawerOptional();
  const [q, setQ] = useState("");
  const [state, setState] = useState<"all" | "active" | "paused">("all");

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return jobs.filter((j) => {
      if (state === "active" && !j.active) return false;
      if (state === "paused" && j.active) return false;
      if (!needle) return true;
      const hay = [j.jobname, j.command, j.queue_name, j.schedule]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(needle);
    });
  }, [jobs, q, state]);

  function openQueue(job: OpsJobB) {
    drawer?.openEntity("ops_queues", job.jobname);
  }

  return (
    <section className="settings-card">
      <h2>System queues — pg_cron / pgmq</h2>
      <p className="settings-hint">
        DB-plane workers. Only allow-listed jobs are toggleable. Core drainers are
        confirm-gated — pausing one stalls ingestion silently, so{" "}
        <strong>queue depth / oldest age</strong> is shown. Non-listed jobs are
        read-only. These are not agent routines (those live on Routines).
      </p>
      <div className="jobs-filter-row">
        <div className="form-field jobs-search">
          <label htmlFor="sq-q">Search</label>
          <input
            id="sq-q"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="job, queue, command…"
          />
        </div>
        <div className="jobs-chips" role="list">
          {(["all", "active", "paused"] as const).map((s) => (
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
        </div>
      </div>
      <DataTable columns={QUEUE_COLS} empty="No system queues match.">
        {shown.length === 0
          ? null
          : shown.map((j) => (
              <tr
                key={j.jobname}
                className="row-clickable"
                onClick={() => openQueue(j)}
              >
                <td>
                  <NameButton onOpen={() => openQueue(j)} title={j.jobname}>
                    {j.jobname}
                  </NameButton>
                </td>
                <td className="mono">{j.schedule}</td>
                <td className="mono" title={j.command}>
                  {truncate(j.command, 80)}
                </td>
                <td>
                  {j.queue_name ? (
                    <span
                      className={`chip ${
                        (j.queue_depth ?? 0) > 0 ? "chip-warn" : "chip-ok"
                      }`}
                      title={`pgmq ${j.queue_name}`}
                    >
                      {j.queue_name}
                      {" · "}
                      {j.queue_depth ?? 0} queued
                      {j.queue_oldest_age_sec != null && (j.queue_depth ?? 0) > 0
                        ? ` · oldest ${fmtSecondsAge(j.queue_oldest_age_sec)}`
                        : ""}
                    </span>
                  ) : (
                    <span className="settings-hint">no pgmq</span>
                  )}
                </td>
                <td title={j.last_run_at || ""}>
                  {j.last_status ? (
                    <>
                      <span className="mono">{j.last_status}</span>{" "}
                      <span className="settings-hint">{fmtAge(j.last_run_at)} ago</span>
                    </>
                  ) : (
                    "—"
                  )}
                </td>
                <td title={j.last_success_at || ""}>
                  {j.last_success_at ? `${fmtAge(j.last_success_at)} ago` : "—"}
                </td>
                <td>
                  <span className={`chip ${j.active ? "chip-ok" : "chip-off"}`}>
                    {j.active ? "active" : "paused"}
                  </span>
                  {j.confirm ? (
                    <span className="chip chip-warn" style={{ marginLeft: 4 }}>
                      confirm
                    </span>
                  ) : null}
                </td>
                <td className="td-actions">
                  <RowActions
                    primaryLabel="Open"
                    onPrimary={() => openQueue(j)}
                    more={
                      j.allowlisted
                        ? [
                            {
                              label: j.active ? "Pause" : "Resume",
                              onClick: () => {
                                if (!busy) onToggle(j);
                              },
                            },
                          ]
                        : undefined
                    }
                  />
                </td>
              </tr>
            ))}
      </DataTable>
    </section>
  );
}

function truncate(s: string | null | undefined, n: number): string {
  if (!s) return "—";
  return s.length <= n ? s : `${s.slice(0, n)}…`;
}
