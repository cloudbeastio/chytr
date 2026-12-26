"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { apiGet } from "@/lib/api/client";
import { fmtAge, MASTER_STATUS_META, type OpsJobsData } from "@/lib/opsJobs";

/**
 * Read-only master-tick status on /health. Controls live on /queue with the
 * other system crons. Reads from actual dispatch, so it won't read "on" while
 * everything is outside-window or unbound.
 */
export function MasterTickTile() {
  const [mt, setMt] = useState<OpsJobsData["master_tick"] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{ jobs: OpsJobsData }>("/cockpit/api/ops/jobs");
      setMt(res.jobs.master_tick);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Admins only (the RPC is is_admin()-gated); for a non-admin the fetch 403s —
  // stay silent rather than showing a scary error on a shared health page.
  if (error) return null;
  if (!mt) return null;

  const s = MASTER_STATUS_META[mt.status] ?? MASTER_STATUS_META.off;

  return (
    <div className="panel-head" style={{ marginTop: "1.25rem" }}>
      <div>
        <h2>Agent-fleet master tick</h2>
        <p>
          {s.hint}{" "}
          <Link href="/queue">Manage queues →</Link>
        </p>
      </div>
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
    </div>
  );
}
