"use client";

import { useCallback, useEffect, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { DeskApprovalRows } from "@/components/DeskApprovalRows";
import { apiGet } from "@/lib/api/client";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import type { DeskApprovalGroup } from "@/lib/approvalsByDesk";

/**
 * Dashboard: approvals grouped by desk; Open ⇄ All toggle (T#######).
 * With `projectId` it is the desk view's "Open Approvals" panel (one desk).
 * On the dash, `seed` is the same `listApprovalsByDesk` result the pending
 * tile counted (`null` while that payload is loading). The All toggle refetches.
 * Desks with nothing to show are hidden; open counts always cover every
 * visible approval, independent of the toggle.
 */
export function ApprovalsByDeskPanel({
  projectId,
  seed,
  queryError,
}: {
  projectId?: string;
  seed?: DeskApprovalGroup[] | null;
  queryError?: string | null;
}) {
  const drawer = useEntityDrawerOptional();
  const [all, setAll] = useState(false);
  const [desks, setDesks] = useState<DeskApprovalGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ include: all ? "all" : "open" });
      if (projectId) qs.set("project_id", projectId);
      const res = await apiGet<{ desks: DeskApprovalGroup[] }>(
        `/cockpit/api/approvals/by-desk?${qs}`,
      );
      setDesks(res.desks);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [all, projectId]);

  useEffect(() => {
    if (!projectId && !all && seed !== undefined) {
      setError(queryError || null);
      setDesks(queryError ? [] : seed);
      return;
    }
    void load();
  }, [all, load, projectId, queryError, seed]);

  // T#######: inside a drawer, Refresh refetches in place. On the dash (seeded,
  // outside any drawer) the tick never moves, so this is a no-op there.
  useOnDrawerRefresh(() => load());

  const shown = (desks ?? []).filter(
    (d) => d.approvals.length > 0 || (d.waiting_count ?? 0) > 0,
  );
  const totalWaiting = (desks ?? []).reduce((n, d) => n + (d.waiting_count ?? 0), 0);
  const title = projectId ? "Open Approvals" : "Approvals by desk";

  return (
    <section className="dash-section" data-testid="approvals-by-desk">
      <h3>
        {title}
        <span className="view-toggle" style={{ marginLeft: 12 }}>
          <button
            type="button"
            className={!all ? "active" : undefined}
            onClick={() => setAll(false)}
          >
            Open
          </button>
          <button
            type="button"
            className={all ? "active" : undefined}
            onClick={() => setAll(true)}
          >
            All
          </button>
        </span>
        {totalWaiting ? (
          <span className="muted" style={{ marginLeft: 12 }} data-testid="approvals-waiting-total">
            Waiting {totalWaiting}
          </span>
        ) : null}
      </h3>
      {error ? <p className="binding-bad">{error}</p> : null}
      {desks === null && !error ? <p className="muted dash-empty">Loading…</p> : null}
      {desks !== null && !shown.length && !error ? (
        <p className="muted dash-empty">
          {all ? "No approvals." : "No open approvals."}
        </p>
      ) : null}
      {shown.map((d) => (
        <div key={d.project_id ?? "none"} className="dash-desk-group">
          {projectId ? null : (
            <h4>
              {d.project_id && drawer ? (
                <button
                  type="button"
                  className="tb-tname"
                  onClick={() => drawer.openEntity("projects", d.project_id!)}
                >
                  {d.desk_name}
                </button>
              ) : (
                d.desk_name
              )}{" "}
              <span className="muted">
                {d.open_count} open
                {d.waiting_count ? ` · Waiting ${d.waiting_count}` : ""}
                {all ? ` · ${d.resolved_count} resolved` : ""}
              </span>
            </h4>
          )}
          <DeskApprovalRows
            rows={d.approvals}
            empty="No approvals."
            onChanged={() => void load()}
          />
        </div>
      ))}
    </section>
  );
}
