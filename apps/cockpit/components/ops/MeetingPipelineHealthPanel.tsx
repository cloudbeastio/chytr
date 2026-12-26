"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet } from "@/lib/api/client";
import type {
  MeetingIngestLane,
  MeetingPipelineHealth,
  MeetingSyncLane,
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

function hoursSince(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return (Date.now() - t) / 3_600_000;
}

/**
 * Lane-1 (meeting-ingest) verdict per the §4 threshold table in
 * (internal design doc):
 * healthy — both counts ≤3 and last run <3h; warn — either count 4-10 or last
 * run 3-6h; breach — either count >10, last run >6h, verdict degraded, or the
 * last PR's CI is red. (The business-hours qualifier on the ">6h" breach rule
 * is not re-derived client-side here — the panel is a glanceable indicator,
 * not the authoritative escalation evaluator, which is a separate wire.)
 */
function ingestKind(lane: MeetingIngestLane): Kind | "none" {
  const pending = lane.pending ?? null;
  const backlog = lane.ready_backlog ?? null;
  if (pending == null && backlog == null && !lane.last_run_at) return "none";

  const maxCount = Math.max(pending ?? 0, backlog ?? 0);
  const age = hoursSince(lane.last_run_at);
  const ciRed =
    typeof lane.ci_status === "string" && /fail|error|red/i.test(lane.ci_status);

  if (
    maxCount > 10 ||
    (age != null && age > 6) ||
    lane.verdict === "degraded" ||
    ciRed
  ) {
    return "crit";
  }
  if (maxCount >= 4 || (age != null && age > 3)) {
    return "warn";
  }
  return "good";
}

/**
 * Lane-2 (sync) verdict per the same §4 table: healthy — drift 0; warn —
 * drift 1-3; breach — drift >3, OR the drift persists after a reconciler run
 * already tried to heal it (reconciler_healed is present but drift is still
 * >0 — the exact "the reconciler itself couldn't heal it" case the design doc
 * calls out as the real-bug signal), OR the last sync run failed outright.
 */
function syncKind(lane: MeetingSyncLane): Kind | "none" {
  const drift = lane.sync_drift ?? null;
  if (
    drift == null &&
    lane.last_sync_at == null &&
    lane.reconciler_healed == null
  ) {
    return "none";
  }
  const syncFailed = lane.last_sync_status === "failed";
  const reconcilerCouldntHeal =
    lane.reconciler_healed != null && (drift ?? 0) > 0;
  if ((drift != null && drift > 3) || reconcilerCouldntHeal || syncFailed) {
    return "crit";
  }
  if (drift != null && drift >= 1) {
    return "warn";
  }
  return "good";
}

const DASH = "—";

export function MeetingPipelineHealthPanel() {
  const [health, setHealth] = useState<MeetingPipelineHealth>({
    meeting_ingest: {},
    sync: {},
  });
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{ pipeline_health: MeetingPipelineHealth }>(
        "/cockpit/api/pipeline-health",
      );
      setHealth(
        res.pipeline_health || { meeting_ingest: {}, sync: {} },
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const ingest = health.meeting_ingest || {};
  const sync = health.sync || {};
  const ingestState = ingestKind(ingest);
  const syncState = syncKind(sync);

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Meeting Pipeline Health</h1>
          <p>
            The hourly meeting-ingest lane and the EOD sync reconciler —
            &ldquo;are all my meetings synced?&rdquo; as a glanceable integer.
          </p>
        </div>
      </div>

      {error ? <div className="error">{error}</div> : null}

      <div className="lane-grid">
        <div className={`card${ingestState !== "none" ? ` card-lane-${ingestState}` : ""}`}>
          <h3>1 · Meeting Ingest</h3>
          <div className="meta">hourly enrich → extract, in-run</div>

          {ingestState === "none" ? (
            <p className="empty">No meeting-ingest run recorded yet.</p>
          ) : (
            <>
              <div className="tiles">
                <Tile
                  n={ingest.pending ?? DASH}
                  label="pending enrichment (Enriched=NO)"
                  kind={
                    ingest.pending != null
                      ? ingest.pending > 10
                        ? "crit"
                        : ingest.pending >= 4
                          ? "warn"
                          : "good"
                      : undefined
                  }
                />
                <Tile
                  n={ingest.ready_backlog ?? DASH}
                  label="ready but unextracted"
                  kind={
                    ingest.ready_backlog != null
                      ? ingest.ready_backlog > 10
                        ? "crit"
                        : ingest.ready_backlog >= 4
                          ? "warn"
                          : "good"
                      : undefined
                  }
                />
                <Tile
                  n={ingest.extracted_last_run ?? DASH}
                  label="extracted last run"
                  kind="good"
                />
                <Tile
                  n={ingest.flagged_needs_review ?? DASH}
                  label="flagged / needs review"
                  kind={ingest.flagged_needs_review ? "warn" : "good"}
                />
              </div>

              <div className="chips">
                <span
                  className={`chip ${
                    ingestState === "good"
                      ? "chip-ok"
                      : ingestState === "warn"
                        ? "chip-warn"
                        : "chip-crit"
                  }`}
                >
                  {ingestState === "good"
                    ? "healthy"
                    : ingestState === "warn"
                      ? "warn"
                      : "breach"}
                </span>
                <span className="chip">
                  last run: {fmtWhen(ingest.last_run_at)}
                </span>
                {ingest.last_run_status ? (
                  <span className="chip">status: {ingest.last_run_status}</span>
                ) : null}
                {ingest.verdict ? (
                  <span className="chip">verdict: {ingest.verdict}</span>
                ) : null}
                {ingest.pr_url ? (
                  <a
                    className="chip"
                    href={ingest.pr_url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    last PR
                  </a>
                ) : null}
              </div>
            </>
          )}
        </div>

        <div className={`card${syncState !== "none" ? ` card-lane-${syncState}` : ""}`}>
          <h3>2 · Sync Health</h3>
          <div className="meta">wiki → cb-main activities, EOD reconciler</div>

          {syncState === "none" ? (
            <p className="empty">No meeting-cleanup sync run recorded yet.</p>
          ) : (
            <>
              <div className="tiles">
                <Tile
                  n={sync.sync_drift ?? DASH}
                  label="sync drift (meetings not yet in db)"
                  kind={
                    sync.sync_drift != null
                      ? sync.sync_drift > 3
                        ? "crit"
                        : sync.sync_drift >= 1
                          ? "warn"
                          : "good"
                      : undefined
                  }
                />
                <Tile
                  n={sync.reconciler_healed ?? DASH}
                  label="healed by last reconciler run"
                  kind="good"
                />
                <Tile
                  n={sync.guardrail_refusals_today ?? DASH}
                  label="guardrail refusals today"
                  kind={sync.guardrail_refusals_today ? "warn" : "good"}
                />
                <Tile
                  n={sync.db_meeting_activities ?? DASH}
                  label="meeting_note activities (wiki) in db"
                  kind="good"
                />
              </div>

              <div className="chips">
                <span
                  className={`chip ${
                    syncState === "good"
                      ? "chip-ok"
                      : syncState === "warn"
                        ? "chip-warn"
                        : "chip-crit"
                  }`}
                >
                  {syncState === "good"
                    ? "healthy"
                    : syncState === "warn"
                      ? "warn"
                      : "breach"}
                </span>
                <span className="chip">
                  last sync: {fmtWhen(sync.last_sync_at)}
                </span>
                {sync.last_sync_status ? (
                  <span className="chip">status: {sync.last_sync_status}</span>
                ) : null}
                {sync.verdict ? (
                  <span className="chip">verdict: {sync.verdict}</span>
                ) : null}
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
