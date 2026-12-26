"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { EntityRef } from "@/components/EntityRef";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { apiGet } from "@/lib/api/client";
import {
  DESK_MEASURE_STATUS_LABEL,
  deskMeasureChipClass,
  formatDeskMeasureTarget,
  formatDeskMeasureValue,
  type DeskGoals,
} from "@/lib/goals";

/**
 * Goal status for a desk: published charters linked to it (or inherited from a
 * parent desk) with live measure values. Reads `goals` off the desk GET. Never
 * breaks the desk drawer — failures render a muted line.
 */
export function DeskGoalsPanel({ projectId }: { projectId: string }) {
  const [goals, setGoals] = useState<DeskGoals | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(
    (silent: boolean, isCancelled: () => boolean = () => false) => {
      if (!silent) {
        setLoading(true);
        setFailed(false);
      }
      return apiGet<{ goals?: DeskGoals }>(`/cockpit/api/projects/${projectId}/desk`)
        .then((data) => {
          if (isCancelled()) return;
          setGoals(data.goals ?? null);
          setFailed(false);
        })
        .catch(() => {
          if (!isCancelled()) setFailed(true);
        })
        .finally(() => {
          if (!isCancelled()) setLoading(false);
        });
    },
    [projectId],
  );

  useEffect(() => {
    let cancelled = false;
    void load(false, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [load]);

  // T#######: drawer Refresh refetches in place (no loading flash, tab kept).
  useOnDrawerRefresh(() => load(true));

  if (loading) return <p className="task-desc">Loading goals…</p>;
  if (failed || !goals || goals.ok === false) {
    return (
      <p className="task-desc related-list-empty" title={goals?.message || goals?.error || undefined}>
        Goals unavailable
      </p>
    );
  }

  const charters = goals.charters ?? [];
  if (charters.length === 0) {
    return (
      <p className="task-desc related-list-empty">
        No published charter linked to this desk (or its parents).{" "}
        <Link href="/goals">Open Goals</Link>
      </p>
    );
  }

  return (
    <div className="form">
      {goals.inherited ? (
        <p className="task-desc">
          Inherited from{" "}
          {goals.source_desk_id ? (
            <EntityRef
              table="projects"
              id={goals.source_desk_id}
              label={goals.source_desk_name || undefined}
            />
          ) : (
            goals.source_desk_name || "a parent desk"
          )}
        </p>
      ) : null}
      {charters.map((c) => (
        <div key={c.id} style={{ marginBottom: "0.75rem" }}>
          <div>
            {/* T####### §2 — the charter name was plain <strong> text and the
                only link on this panel went to the generic /goals list. It now
                opens this charter's own drawer. */}
            <EntityRef
              table="charters"
              id={c.id}
              label={<strong>{c.title || "(untitled)"}</strong>}
            />{" "}
            <span className="chip chip-off">{c.scope}</span>{" "}
            <span className="chip chip-off">v{c.version}</span>{" "}
            <span className="chip chip-off">{c.link}</span>
            {goals.inherited ? (
              <span className="task-desc"> · Inherited from {goals.source_desk_name || "a parent desk"}</span>
            ) : null}
          </div>
          {(c.measures ?? []).length ? (
            <ul className="drawer-activity">
              {(c.measures ?? []).map((m) => (
                <li key={m.id}>
                  <span className="atype">{m.period}</span>
                  <span className="asummary">
                    <EntityRef
                      table="metric_catalog"
                      id={m.metric_key}
                      label={m.name || m.metric_key}
                      noGlyph
                    />
                    : {formatDeskMeasureValue(m)} · target{" "}
                    {formatDeskMeasureTarget(m)}
                  </span>
                  <span
                    className={deskMeasureChipClass(m.status)}
                    title={m.status === "error" ? m.error || undefined : undefined}
                  >
                    {m.status ? DESK_MEASURE_STATUS_LABEL[m.status] : "—"}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="task-desc related-list-empty">No measures on this charter.</p>
          )}
        </div>
      ))}
    </div>
  );
}
