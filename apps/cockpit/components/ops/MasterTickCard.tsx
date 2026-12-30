"use client";

import Link from "next/link";
import {
  fmtAge,
  MASTER_STATUS_META,
  type MasterTick,
  type OpsJobB,
} from "@/lib/opsJobs";

const MASTER_TICK_JOB = "ops-heartbeat-tick";

/** Master-tick status + on/off. Lives on /queue with the other system crons. */
export function MasterTickCard({
  mt,
  busy,
  onToggle,
  planeB,
}: {
  mt: MasterTick;
  busy: boolean;
  onToggle: (job: OpsJobB) => void;
  planeB: OpsJobB[];
}) {
  const s = MASTER_STATUS_META[mt.status] ?? MASTER_STATUS_META.off;
  const tickJob = planeB.find((j) => j.jobname === MASTER_TICK_JOB);
  return (
    <section className="settings-card">
      <h2>Master tick</h2>
      <p className="settings-hint">
        The hourly clock (<code className="mono">ops-heartbeat-tick</code>). On =
        pg_cron fires the edge function each hour; the edge then applies the
        business-hours window. Off = no agent-fleet job wakes on a schedule.
        Status is read from actual dispatch (last heartbeat + newest job
        work-item), not the pg_cron flag alone — so it can&rsquo;t read
        &ldquo;on&rdquo; while everything is outside-window or unbound.{" "}
        <strong>Repair scheduled jobs</strong> in the header only reinstalls this
        clock if it is missing — it is not this on/off. Tick history:{" "}
        <Link href="/logs">Logs</Link>.
      </p>
      <div className="tiles">
        <div className="tile">
          <div className={`n ${s.kind}`}>{s.label}</div>
          <div className="l">master tick</div>
        </div>
        <div className="tile">
          <div className="n">{mt.jobs_dispatched}</div>
          <div className="l">dispatched (last tick)</div>
        </div>
        <div className="tile">
          <div className={`n ${mt.jobs_skipped_unbound > 0 ? "warn" : ""}`}>
            {mt.jobs_skipped_unbound}
          </div>
          <div className="l">skipped · unbound</div>
        </div>
        <div className="tile">
          <div className="n">{fmtAge(mt.last_tick_at)}</div>
          <div className="l">since last tick</div>
        </div>
      </div>
      <p className="settings-hint">{s.hint}</p>
      {tickJob ? (
        <button
          type="button"
          className={`btn ${mt.cron_active ? "btn-bad" : "btn-good"}`}
          disabled={busy}
          onClick={() => onToggle(tickJob)}
        >
          {mt.cron_active ? "Turn master tick off …" : "Turn master tick on …"}
        </button>
      ) : null}
    </section>
  );
}
