"use client";

import Link from "next/link";
import { useState } from "react";
import { apiSend } from "@/lib/api/client";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import type { RelatedWork } from "@/lib/relatedWork";

function activityLabel(type: string): string {
  const t = type.toLowerCase();
  if (t.includes("gmail") || t === "email") return "email";
  if (t.includes("calendar")) return "calendar";
  if (t.includes("meeting")) return "meeting";
  if (t.includes("brief")) return "brief";
  return t.replace(/_/g, " ");
}

/**
 * Timeline card work strip: approvals (actionable), tasks, related activities,
 * each with a + to add task/comment onto the card.
 */
export function TimelineCardWork({
  work,
  onAddTask,
  onAddComment,
  onChanged,
  hideApprovals = false,
  hideTasks = false,
  hideActivity = false,
  hideLabels = false,
}: {
  work?: RelatedWork | null;
  onAddTask: () => void;
  onAddComment: () => void;
  onChanged: () => void;
  hideApprovals?: boolean;
  hideTasks?: boolean;
  hideActivity?: boolean;
  hideLabels?: boolean;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const drawer = useEntityDrawerOptional();
  const [error, setError] = useState<string | null>(null);

  const approvals = work?.approvals || [];
  const tasks = work?.tasks || [];
  const activities = work?.activities || [];

  async function resolveApproval(
    id: string,
    status: "approved" | "rejected",
  ) {
    setBusy(`ap:${id}:${status}`);
    setError(null);
    try {
      await apiSend(`/cockpit/api/approvals/${id}`, "PATCH", { status });
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function completeTask(id: string) {
    setBusy(`task:${id}`);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${id}/complete`, "POST");
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function promoteTask(id: string) {
    setBusy(`task:${id}:promote`);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${id}/promote`, "POST");
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="timeline-work">
      {error ? <div className="error">{error}</div> : null}

      {hideApprovals ? null : (
      <div className="related-work-group">
        {hideLabels ? null : (
        <div className="related-work-label">
          Approvals
          {approvals.length ? (
            <Link href="/approvals" className="related-work-more">
              all
            </Link>
          ) : null}
        </div>
        )}
        {approvals.length ? (
          <ul className="timeline-work-list">
            {approvals.map((a) => {
              const pending = a.status === "pending";
              return (
                <li key={a.id} className="timeline-work-row">
                  <div className="timeline-work-main">
                    <span
                      className={`chip ${pending ? "chip-warn" : "chip-ok"}`}
                    >
                      {a.status}
                    </span>{" "}
                    <span className="chip chip-shared">
                      {a.item_type.replace(/_/g, " ")}
                    </span>{" "}
                    <span className="related-work-title">{a.title}</span>
                  </div>
                  {pending ? (
                    <div className="timeline-work-actions">
                      {a.item_type === "cockpit_question" ? (
                        // T#######: a question card may carry options; answer it
                        // in the approvals drawer (one button per option there).
                        <button
                          type="button"
                          className="btn btn-good btn-tiny"
                          disabled={busy != null}
                          onClick={() => drawer?.openEntity("approvals", a.id)}
                        >
                          Answer…
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-good btn-tiny"
                          disabled={busy != null}
                          onClick={() => void resolveApproval(a.id, "approved")}
                        >
                          Approve
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-bad btn-tiny"
                        disabled={busy != null}
                        onClick={() => void resolveApproval(a.id, "rejected")}
                      >
                        Reject
                      </button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        {hideLabels ? null : (
        <button
          type="button"
          className="btn btn-tiny timeline-add"
          onClick={onAddTask}
          title="Add task (linked to this brief/meeting)"
        >
          +
        </button>
        )}
      </div>
      )}

      {hideTasks ? null : (
      <div className="related-work-group">
        {hideLabels ? null : (
        <div className="related-work-label">
          Tasks
          {tasks.length ? (
            <Link href="/tasks" className="related-work-more">
              board
            </Link>
          ) : null}
        </div>
        )}
        {tasks.length ? (
          <ul className="timeline-work-list">
            {tasks.map((t) => {
              const st = t.status.toLowerCase();
              const canPromote = st === "backlog";
              const canComplete = st === "doing" || st === "todo";
              return (
                <li key={t.id} className="timeline-work-row">
                  <div className="timeline-work-main">
                    <span className="chip chip-CB">{t.status}</span>{" "}
                    <span className="related-work-title">{t.title}</span>
                  </div>
                  <div className="timeline-work-actions">
                    {canPromote ? (
                      <button
                        type="button"
                        className="btn btn-tiny"
                        disabled={busy != null}
                        onClick={() => void promoteTask(t.id)}
                      >
                        Promote
                      </button>
                    ) : null}
                    {canComplete ? (
                      <button
                        type="button"
                        className="btn btn-good btn-tiny"
                        disabled={busy != null}
                        onClick={() => void completeTask(t.id)}
                      >
                        Done
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : null}
        <button
          type="button"
          className="btn btn-tiny timeline-add"
          onClick={onAddTask}
          title="Add task"
        >
          +
        </button>
      </div>
      )}

      {hideActivity ? null : (
      <div className="related-work-group">
        <div className="related-work-label">Related activity</div>
        {activities.length ? (
          <ul className="timeline-work-list">
            {activities.map((a) => (
              <li key={a.id} className="timeline-work-row">
                <div className="timeline-work-main">
                  <span className="chip chip-shared">
                    {activityLabel(a.type)}
                  </span>{" "}
                  <span className="related-work-title">{a.summary}</span>
                  {a.occurred_at ? (
                    <span className="timeline-work-when">
                      {" "}
                      · {new Date(a.occurred_at).toLocaleDateString()}
                    </span>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : null}
        <button
          type="button"
          className="btn btn-tiny timeline-add"
          onClick={onAddComment}
          title="Add comment"
        >
          +
        </button>
      </div>
      )}
    </div>
  );
}
