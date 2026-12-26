"use client";

import { useEffect, useState } from "react";
import { ActivityRelated } from "@/components/ActivityRelated";
import { RelatedChips } from "@/components/RelatedChips";
import { apiGet } from "@/lib/api/client";
import type { ActivityListItem } from "@/lib/activitiesList";

type Payload = {
  activities?: ActivityListItem[];
};

function formatWhen(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

/** Non-entity drawer body for one activity. */
export function ActivityDetail({ id }: { id: string }) {
  const [row, setRow] = useState<ActivityListItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void apiGet<Payload>(`/cockpit/api/activities?id=${encodeURIComponent(id)}`)
      .then((res) => {
        if (cancelled) return;
        setRow(res.activities?.[0] || null);
      })
      .catch((e) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  if (loading) return <p className="task-desc">Fetching activity…</p>;
  if (error) return <div className="error">{error}</div>;
  if (!row) return <div className="empty">Activity not found.</div>;

  return (
    <>
      <dl className="drawer-dl">
        <div className="drawer-row">
          <dt>Summary</dt>
          <dd>{row.summary || "—"}</dd>
        </div>
        <div className="drawer-row">
          <dt>When</dt>
          <dd>{formatWhen(row.occurred_at)}</dd>
        </div>
        <div className="drawer-row">
          <dt>Type</dt>
          <dd>{row.type}</dd>
        </div>
        <div className="drawer-row">
          <dt>Quality</dt>
          <dd>{row.quality_class || "—"}</dd>
        </div>
        <div className="drawer-row">
          <dt>Source</dt>
          <dd>{row.source || "—"}</dd>
        </div>
        <div className="drawer-row">
          <dt>Links</dt>
          <dd>
            {row.links.length ? (
              <RelatedChips
                related={row.links.map((l) => ({
                  type: l.type,
                  id: l.id,
                  name: l.name,
                }))}
              />
            ) : (
              "No CRM links"
            )}
          </dd>
        </div>
      </dl>
      <ActivityRelated activityId={row.id} />
    </>
  );
}
