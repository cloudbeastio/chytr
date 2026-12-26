"use client";

import { Icon } from "@/components/task/drawerA/icons";
import type { TaskWorkItem } from "@/lib/workItems";
import { workItemIsOpen } from "@/lib/workItems";
import { ptStamp, roleLabel, sessionKindLabel, workItemLabel } from "@/lib/task/drawerTimeline";

function statusWord(w: TaskWorkItem): string {
  if (w.live) return "Live";
  if (workItemIsOpen(w)) return w.status === "pending" ? "Queued" : "Open";
  switch (w.status) {
    case "done":
      return "Done";
    case "failed":
      return "Failed";
    case "timed_out":
      return "Timed out";
    case "blocked":
      return "Blocked";
    case "cancelled":
      return "Cancelled";
    default:
      return w.status;
  }
}

/** Sessions — every work item on the task, newest first; one click opens its session. */
export function SessionsTab({
  workItems,
  onOpenSession,
}: {
  workItems: TaskWorkItem[];
  onOpenSession: (url: string) => void;
}) {
  const rows = [...workItems].sort((a, b) => {
    const ta = Date.parse(a.claimed_at ?? a.created_at ?? "") || 0;
    const tb = Date.parse(b.claimed_at ?? b.created_at ?? "") || 0;
    return tb - ta;
  });
  return (
    <div className="tda-pane" data-testid="tda-sessions">
      <h2>Work sessions</h2>
      {rows.length === 0 ? <p className="tda-hint">No work items on this task yet.</p> : null}
      {rows.map((w) => {
        const url = w.session_url;
        const word = statusWord(w);
        return (
          <button
            type="button"
            className="tda-resource"
            key={w.id}
            disabled={!url}
            onClick={() => url && onOpenSession(url)}
            title={url ? `Open ${sessionKindLabel(w.session_kind)} session` : "No session recorded"}
          >
            <Icon name="session" size={19} />
            <span>
              <b>
                {roleLabel(w.role, w.kind)} · {w.claimed_by_name ?? sessionKindLabel(w.session_kind)}
              </b>
              <small>
                {workItemLabel(w)} · {ptStamp(w.claimed_at ?? w.created_at)} PT ·{" "}
                {sessionKindLabel(w.session_kind)}
                {w.via_escalation && w.task_short_id ? ` · via ${w.task_short_id}` : ""}
              </small>
            </span>
            <span className={`tda-line${url ? " tda-link" : " tda-meta"}`}>
              {url ? word : `${word} · no session`}
              {url ? <Icon name="arrow" size={14} /> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
