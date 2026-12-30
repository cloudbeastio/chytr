"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Modal } from "@/components/Modal";
import { MasterTickCard } from "@/components/ops/MasterTickCard";
import { SystemQueuesTable } from "@/components/ops/SystemQueuesTable";
import { apiGet, apiSend } from "@/lib/api/client";
import { type QueueData, type QueueJobRow } from "@/lib/cbmainOps";
import type { MeetingSyncCheck, OpsJobB, OpsJobsData } from "@/lib/opsJobs";
import { shortIdLabel } from "@/lib/shortId";

type Confirm = { title: string; body: string; run: () => void } | null;

export function QueuePanel() {
  const [queue, setQueue] = useState<QueueData>({});
  const [jobs, setJobs] = useState<OpsJobsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [qRes, jRes] = await Promise.all([
        apiGet<{ queue: QueueData }>("/cockpit/api/queue"),
        apiGet<{ jobs: OpsJobsData }>("/cockpit/api/ops/jobs").catch(() => null),
      ]);
      setQueue(qRes.queue || {});
      if (jRes?.jobs) setJobs(jRes.jobs);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const inProgress = queue.in_progress || [];

  async function heartbeat(action: "bootstrap" | "run_now") {
    setBusy(action);
    setError(null);
    setOk(null);
    try {
      await apiSend("/cockpit/api/queue/heartbeat", "POST", { action });
      setOk(action === "bootstrap" ? "Heartbeat cron repaired" : "Tick dispatched");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  function toggleB(job: OpsJobB) {
    const next = !job.active;
    const act = () =>
      void (async () => {
        setBusy(`cron:${job.jobname}`);
        setError(null);
        setOk(null);
        try {
          await apiSend("/cockpit/api/ops/jobs", "POST", {
            plane: "B",
            jobname: job.jobname,
            active: next,
          });
          setOk(`${job.jobname} ${next ? "activated" : "paused"}`);
          await load();
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(null);
        }
      })();
    // The sync saves real notes from its next run, so show how many before it starts.
    if (next && job.jobname === "notion-sync-poll") {
      void (async () => {
        setBusy(`cron:${job.jobname}`);
        setError(null);
        setOk(null);
        try {
          const { check } = await apiSend<{ check: MeetingSyncCheck }>("/cockpit/api/ops/jobs", "POST", {
            action: "check_meeting_sync",
          });
          setConfirm({
            title: "Turn on Notion meeting sync?",
            body:
              `The check found ${check.would_save} meeting note${check.would_save === 1 ? "" : "s"} to save` +
              ` and ${check.already_saved} already saved. Nothing has been saved yet.` +
              " Once on, it saves up to 25 notes an hour and keeps looking for new ones.",
            run: act,
          });
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(null);
        }
      })();
      return;
    }
    if (job.confirm) {
      setConfirm({
        title: `${next ? "Activate" : "Pause"} ${job.jobname}?`,
        body: next
          ? "This is infra plumbing. Turning it on resumes its DB-plane work."
          : "This is infra plumbing — pausing it stalls its DB-plane work silently (the backlog only shows as queue depth). Are you sure?",
        run: act,
      });
      return;
    }
    act();
  }

  const jobsBusy = busy != null;

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Queues</h1>
          <p>
            System pg_cron workers, pgmq backlogs, and the master tick. Agent
            routines live on <Link href="/settings/routines">Routines</Link>. Ticks and
            recent runs live on <Link href="/logs">Logs</Link>. Live tickets here
            are the in-flight slice of <Link href="/work-items">Work Items</Link>.
            Master tick on/off is the hourly clock. Repair scheduled jobs
            reinstalls jobs that are missing. Run tick now fires once.
          </p>
        </div>
        <div className="actions">
          <button
            type="button"
            className="btn"
            disabled={jobsBusy}
            title="Reinstall scheduled jobs that are missing. Not an on/off switch; use the switches below."
            onClick={() => void heartbeat("bootstrap")}
          >
            {busy === "bootstrap" ? "…" : "Repair scheduled jobs"}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={jobsBusy}
            onClick={() => void heartbeat("run_now")}
          >
            {busy === "run_now" ? "…" : "Run tick now"}
          </button>
        </div>
      </div>

      {error ? <div className="error">{error}</div> : null}
      {ok ? <div className="ok">{ok}</div> : null}

      <div className="subhead">
        In progress{" "}
        <Link href="/work-items" className="settings-hint">
          full ledger → Work Items
        </Link>
      </div>
      <p className="settings-hint">
        Live tickets only (<code className="mono">pending</code> /{" "}
        <code className="mono">claimed</code> / <code className="mono">running</code>
        ). Same rows as Work Items with those filters — not a second source.
      </p>
      <JobTable
        empty="Nothing in progress."
        headers={["Job / ref", "Status", "Claimed by", "Heartbeat", "Error"]}
        rows={inProgress}
        render={(r) => (
          <tr key={`${r.ref}-${r.status}`}>
            <td>
              {shortIdLabel(r.short_id) ? (
                <span className="mono" style={{ opacity: 0.6, marginRight: 6 }}>
                  {shortIdLabel(r.short_id)}
                </span>
              ) : null}
              {r.ref || r.kind || "—"}
            </td>
            <td>
              <span className="chip chip-warn">{r.status || "—"}</span>
            </td>
            <td>{r.claimed_by || "—"}</td>
            <td>
              {r.last_heartbeat_at
                ? new Date(r.last_heartbeat_at).toLocaleString()
                : "—"}
            </td>
            <td>{r.error || "—"}</td>
          </tr>
        )}
      />

      {jobs ? (
        <>
          <MasterTickCard
            mt={jobs.master_tick}
            busy={jobsBusy}
            onToggle={toggleB}
            planeB={jobs.plane_b}
          />
          <SystemQueuesTable
            jobs={jobs.plane_b}
            busy={jobsBusy}
            onToggle={toggleB}
          />
        </>
      ) : null}

      <p className="settings-hint">
        Heartbeat ticks and recent runs moved to <Link href="/logs">Logs</Link>.
      </p>

      <Modal
        open={confirm != null}
        title={confirm?.title ?? ""}
        onClose={() => setConfirm(null)}
        footer={
          <>
            <button
              type="button"
              className="btn"
              disabled={jobsBusy}
              onClick={() => setConfirm(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-warn"
              disabled={jobsBusy}
              onClick={() => {
                const run = confirm?.run;
                setConfirm(null);
                run?.();
              }}
            >
              Confirm
            </button>
          </>
        }
      >
        <p>{confirm?.body}</p>
      </Modal>
    </>
  );
}

function JobTable({
  empty,
  headers,
  rows,
  render,
}: {
  empty: string;
  headers: string[];
  rows: QueueJobRow[];
  render: (r: QueueJobRow) => React.ReactNode;
}) {
  if (!rows.length) return <div className="empty">{empty}</div>;
  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>{rows.map((r) => render(r))}</tbody>
      </table>
    </div>
  );
}
