"use client";

import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api/client";
import { kicksOffLines } from "@/lib/kicksOff";

/** Compact "Kicks off" block. Renders nothing when there are no lines. */
export function KicksOffBlock({ items }: { items: unknown }) {
  const lines = kicksOffLines(items);
  if (!lines.length) return null;
  return (
    <div className="kicks-off" aria-label="Kicks off">
      <strong className="kicks-off-h">Kicks off</strong>
      <ul>
        {lines.map((l, i) => (
          <li key={`${i}-${l}`}>{l}</li>
        ))}
      </ul>
    </div>
  );
}

export function ApprovalKicksOff({ approval }: { approval: { kicks_off?: unknown } }) {
  return <KicksOffBlock items={approval.kicks_off} />;
}

/** Board Close confirm: fetches `task_kicks_off` for a task being closed. */
export function TaskKicksOff({ taskId }: { taskId: string }) {
  const [items, setItems] = useState<unknown>([]);
  useEffect(() => {
    let cancelled = false;
    setItems([]);
    void apiGet<{ kicks_off?: unknown }>(`/cockpit/api/tasks/${taskId}/kicks-off`)
      .then((r) => {
        if (!cancelled) setItems(r.kicks_off ?? []);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [taskId]);
  return <KicksOffBlock items={items} />;
}
