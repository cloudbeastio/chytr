"use client";

import type { HistoryItem } from "@/lib/execution/types";

type Props = {
  items: HistoryItem[];
  complete: boolean;
  loading?: boolean;
  error?: string | null;
  onLoadMore?: () => void;
};

export function TaskActivityTab({
  items,
  complete,
  loading,
  error,
  onLoadMore,
}: Props) {
  if (loading && items.length === 0) {
    return <p className="task-desc">Loading activity…</p>;
  }
  if (error) return <p className="error">{error}</p>;

  return (
    <div className="tb-sect">
      {!complete ? (
        <div className="callout warn" role="status">
          History incomplete — some sources could not be read. Actions may be stale until you
          refresh.
        </div>
      ) : null}
      {items.length === 0 ? (
        <p className="task-desc">No activity recorded yet.</p>
      ) : (
        <ul className="task-activity-list">
          {items.map((item) => (
            <li key={item.id} style={{ marginBottom: 12 }}>
              <div className="mono" style={{ fontSize: "0.85em", opacity: 0.7 }}>
                {new Date(item.at).toLocaleString()} · {item.kind}
              </div>
              <span>
                {item.actor?.label ? `${item.actor.label}: ` : null}
                {item.summary}
              </span>
            </li>
          ))}
        </ul>
      )}
      {onLoadMore ? (
        <button type="button" className="btn" disabled={loading} onClick={onLoadMore}>
          {loading ? "Loading…" : "Load more"}
        </button>
      ) : null}
    </div>
  );
}