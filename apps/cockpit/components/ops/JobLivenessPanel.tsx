"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet } from "@/lib/api/client";
import type {
  JobLiveness,
  JobLivenessCron,
  JobLivenessFinding,
  JobLivenessQueue,
} from "@/lib/cbmainOps";

type Kind = "good" | "warn" | "crit";

function Tile({
  n,
  label,
  kind,
}: {
  n: string | number;
  label: string;
  kind?: Kind;
}) {
  return (
    <div className="tile">
      <div className={`n ${kind || ""}`}>{n}</div>
      <div className="l">{label}</div>
    </div>
  );
}

function fmtWhen(iso: string | null | undefined): string {
  if (!iso) return "never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString();
}

/** Hours open, rendered as the duration the operator actually reads it as. */
function fmtOpen(hours: number | null | undefined): string {
  if (hours == null) return "—";
  if (hours < 1) return `${Math.round(hours * 60)}m`;
  if (hours < 48) return `${hours.toFixed(1)}h`;
  return `${(hours / 24).toFixed(1)}d`;
}

function sevKind(severity: string | null | undefined): Kind {
  if (severity === "crit") return "crit";
  if (severity === "warn") return "warn";
  return "good";
}

/**
 * WS-0 job-liveness monitor panel.
 *
 * Plan: (internal design doc) (WS-0)
 * RPC:  public.cockpit_job_liveness()
 *
 * Three blind spots, each named with the audit finding it would have caught:
 * routine streaks (F5, F7) · cron failures AND cron absence (F1, F3, F7) ·
 * queue depth and oldest-message age (F1).
 *
 * Two rendering rules this panel keeps deliberately:
 *  1. "No data yet" is NOT "healthy". A monitor that has never ticked must not
 *     render as green zeros — that is the exact false-confidence failure the
 *     whole workstream exists to remove.
 *  2. The cron block lists EVERY disabled cron, not just the alerting ones. The
 *     task brief is explicit: list them, do not judge them. A disabled cron
 *     with a dated reason on file reads as documented; one without reads as
 *     UNEXPLAINED.
 *
 * Read-only surface. No control here enables a cron, drains a queue, or
 * restarts a worker.
 */
export function JobLivenessPanel() {
  const [data, setData] = useState<JobLiveness | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const r = await apiGet<{ job_liveness: JobLiveness }>(
        "/cockpit/api/job-liveness",
      );
      setData(r.job_liveness);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <section className="panel">
        <div className="panel-head">
          <div>
            <h1>Job Liveness</h1>
          </div>
        </div>
        <p className="empty">Loading…</p>
      </section>
    );
  }

  if (err || !data) {
    // Surfaced, never swallowed: a monitor whose own read is broken is exactly
    // the thing that must not fail silently.
    return (
      <section className="panel">
        <div className="panel-head">
          <div>
            <h1>Job Liveness</h1>
          </div>
        </div>
        <p className="empty">Could not read the monitor: {err || "no data"}</p>
      </section>
    );
  }

  const s = data.summary || {};
  const findings: JobLivenessFinding[] = data.findings || [];
  const crons: JobLivenessCron[] = data.crons || [];
  const queues: JobLivenessQueue[] = data.queues || [];
  const disabled = crons.filter((c) => c.active === false);
  const provisional = (s.thresholds_provisional ?? 0) > 0;

  // The monitor has never recorded anything: distinct from "all clear".
  const neverTicked = s.as_of == null;

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h1>Job Liveness</h1>
          <p>
            Is a job running green and doing nothing? Routine streaks, cron
            failures <em>and cron absence</em>, queue depth and age —{" "}
            {data.generated_at ? fmtWhen(data.generated_at) : "—"}
            {data.in_business_window === false
              ? " · outside the operator's window (recording, not alerting)"
              : ""}
          </p>
        </div>
      </div>

      {neverTicked ? (
        <p className="empty">
          The monitor has not recorded a pass yet — this is <em>not</em> a
          healthy reading. It records hourly (pg_cron <code>job-liveness-monitor</code>).
        </p>
      ) : null}

      <div className="tiles">
        <Tile
          n={s.open_alerts ?? "—"}
          label="open alerts"
          kind={(s.open_alerts ?? 0) > 0 ? "crit" : "good"}
        />
        <Tile
          n={s.routine_streaks ?? "—"}
          label="routine streaks"
          kind={(s.routine_streaks ?? 0) > 0 ? "warn" : "good"}
        />
        <Tile
          n={s.crons_disabled_unexplained ?? "—"}
          label="crons off, no reason"
          kind={(s.crons_disabled_unexplained ?? 0) > 0 ? "warn" : "good"}
        />
        <Tile
          n={s.cron_failure_streaks ?? "—"}
          label="cron failure streaks"
          kind={(s.cron_failure_streaks ?? 0) > 0 ? "warn" : "good"}
        />
        <Tile
          n={s.queue_breaches ?? "—"}
          label="queue breaches"
          kind={(s.queue_breaches ?? 0) > 0 ? "crit" : "good"}
        />
        <Tile n={fmtOpen(s.oldest_open_hours)} label="oldest open" />
      </div>

      {provisional ? (
        <p className="empty" style={{ marginTop: "0.75rem" }}>
          ⚠ {s.thresholds_provisional} threshold(s) are agent{" "}
          <strong>placeholders</strong> awaiting your decision — the counts above
          are directionally right, the cut-offs are unconfirmed. Tune them in{" "}
          <code>public.job_liveness_thresholds</code>.
        </p>
      ) : null}

      <div className="subhead">
        Open findings <span>job_liveness_findings (durable ledger)</span>
      </div>
      {findings.length ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Check</th>
                <th>Subject</th>
                <th>What</th>
                <th>Open</th>
                <th>Seen</th>
              </tr>
            </thead>
            <tbody>
              {findings.map((f, i) => (
                <tr key={f.id || `${f.check_kind}-${f.subject}-${i}`}>
                  <td>
                    <span className={`chip ${sevKind(f.severity) === "good" ? "chip-ok" : sevKind(f.severity) === "warn" ? "chip-warn" : "chip-crit"}`}>
                      {f.check_kind || "—"}
                    </span>
                  </td>
                  <td>{f.subject || "—"}</td>
                  <td>{f.headline || "—"}</td>
                  <td>{fmtOpen(f.open_hours)}</td>
                  <td>{f.observation_count ?? "—"}×</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty">
          {neverTicked
            ? "No pass recorded yet."
            : "No open findings — every routine, cron and queue is inside threshold."}
        </p>
      )}

      <div className="subhead">
        Disabled crons <span>listed, not judged — a disable needs a dated reason</span>
      </div>
      {disabled.length ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Job</th>
                <th>Schedule</th>
                <th>Reason on file</th>
              </tr>
            </thead>
            <tbody>
              {disabled.map((c, i) => (
                <tr key={c.jobname || `cron-${i}`}>
                  <td>{c.jobname || "—"}</td>
                  <td>
                    <code>{c.schedule || "—"}</code>
                  </td>
                  <td>
                    {c.disable_reason ? (
                      <>
                        <span className="chip chip-ok">
                          {c.disable_disposition || "documented"}
                        </span>{" "}
                        {c.disable_reason}
                      </>
                    ) : (
                      <span className="chip chip-warn">UNEXPLAINED</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty">No pg_cron job is disabled.</p>
      )}

      <div className="subhead">
        Queues <span>pgmq depth + oldest-message age</span>
      </div>
      {queues.length ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Queue</th>
                <th>Depth</th>
                <th>Oldest</th>
                <th>Lifetime</th>
              </tr>
            </thead>
            <tbody>
              {queues.map((q, i) => (
                <tr key={q.queue_name || `queue-${i}`}>
                  <td>
                    {q.breach ? (
                      <span className="chip chip-crit">{q.queue_name}</span>
                    ) : (
                      q.queue_name
                    )}
                  </td>
                  <td>{q.queue_length ?? "—"}</td>
                  <td>{fmtOpen(q.oldest_age_hours)}</td>
                  <td>{q.total_messages ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty">No queues reported.</p>
      )}
    </section>
  );
}
