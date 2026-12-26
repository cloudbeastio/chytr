"use client";

import type { MouseEvent, PointerEvent } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { likelyDuplicatesFromApproval } from "@/lib/taskDuplicateCandidates";
import type { Approval } from "@/lib/types";

/** Likely-duplicate tasks on a promote card. Renders nothing when the list is empty. */
export function TaskDuplicateNotice({ approval }: { approval: Approval }) {
  const drawer = useEntityDrawerOptional();
  const hits = approval.item_type === "task_promote"
    ? likelyDuplicatesFromApproval(approval.metadata)
    : [];
  if (!hits.length) return null;
  const stop = (e: PointerEvent | MouseEvent) => e.stopPropagation();

  return (
    <div className="task-dupes" onPointerDown={stop}>
      <p className="task-dupes-label">Likely duplicates</p>
      <ul className="task-dupes-list">
        {hits.map((hit) => (
          <li key={`${hit.for_task_id ?? ""}-${hit.task_id}`}>
            <button
              type="button"
              className="btn-link"
              onClick={(e) => {
                stop(e);
                drawer?.openEntity("tasks", hit.task_id);
              }}
              title={hit.task_id}
            >
              {hit.short_id ?? "Open task"}
            </button>
            {hit.status ? ` · ${hit.status}` : ""}
            {` · ${Math.round(hit.similarity * 100)}%`}
            <span className="task-desc"> — {hit.title.length > 120 ? `${hit.title.slice(0, 120)}…` : hit.title}</span>
          </li>
        ))}
      </ul>
      <style>{`
        .task-dupes { margin: 0.15rem 0 0.45rem; }
        .task-dupes-label {
          margin: 0 0 0.2rem;
          font-size: 0.75rem;
          font-weight: 700;
          letter-spacing: 0.02em;
          color: var(--muted, #8a7a4a);
        }
        .task-dupes-list {
          margin: 0;
          padding-left: 1.1rem;
          font-size: 0.85rem;
        }
        .task-dupes-list li { margin: 0.15rem 0; }
      `}</style>
    </div>
  );
}
