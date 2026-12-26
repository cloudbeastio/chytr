"use client";

import { useCallback, useEffect, useState } from "react";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { apiGet } from "@/lib/api/client";
import { TbFold } from "@/components/TbFold";

type ActivityRow = {
  id: string;
  type: string;
  source: string | null;
  occurred_at: string | null;
  summary: string | null;
  quality_class: string | null;
  work_type: string | null;
  mention_status: string;
};

function formatWhen(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

/**
 * Activity list for one task — the activities mentioned/linked to it via
 * `mentions` (entity_type='task'). A task has no typed activity_*_links
 * table (see activity_links_v), so this reads the generic mention path.
 */
export function TaskActivities({ taskId }: { taskId: string }) {
  const entityDrawer = useEntityDrawerOptional();
  const [rows, setRows] = useState<ActivityRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await apiGet<{ activities: ActivityRow[] }>(
        `/cockpit/api/tasks/${taskId}/activities`,
      );
      setRows(res.activities || []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [taskId]);

  useEffect(() => {
    void load();
  }, [load]);
  // T#######: refetch in place when the enclosing drawer's Refresh is clicked.
  useOnDrawerRefresh(() => load(true));

  function openActivity(id: string) {
    entityDrawer?.openEntity("activities", id);
  }

  return (
    <TbFold title="Activity" defaultOpen={false}>
      {error ? <div className="error">{error}</div> : null}
      {!error && loading ? (
        <p className="tb-hint">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="tb-hint">No linked activity yet.</p>
      ) : (
        <div className="tb-links">
          {rows.map((a) => (
            <button
              key={a.id}
              type="button"
              className="tb-lrow"
              onClick={() => openActivity(a.id)}
            >
              <span
                className="tb-ic"
                style={{
                  background: "var(--accent-dim)",
                  color: "var(--accent)",
                  border: "1px solid var(--accent)",
                }}
              >
                Ac
              </span>
              <span>
                <span className="tb-lt">
                  {a.type} · {formatWhen(a.occurred_at)}
                  {a.mention_status !== "observed" ? ` · ${a.mention_status}` : ""}
                </span>
                <span className="tb-ln">{a.summary || "(no summary)"}</span>
              </span>
              <span className="tb-arw">→</span>
            </button>
          ))}
        </div>
      )}
    </TbFold>
  );
}
