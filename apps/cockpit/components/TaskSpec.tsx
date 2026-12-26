"use client";

/**
 * Task-spec panel — renders a task's full `description` (the entire agent
 * handoff) on the approval card that fronts it, so the operator can read (and, while
 * the task is still `backlog`, edit) the real spec instead of the ~80-char
 * `approvals.summary` blurb. Mirrors `MergeReview`'s shape: mounted by both
 * `SwipeDetail` and `ApprovalsList`, fetches its own data from a dedicated
 * read route, renders nothing when there's no linked task.
 *
 * Data: `GET /cockpit/api/approvals/:id/task-context` — reads `public.tasks`
 * LIVE via `approval_task_links` on every render. Deliberately NOT snapshotted
 * onto the approval (`item_snapshot`) — a snapshot could drift from the
 * description the dispatched agent actually executes, showing the operator one spec
 * while a different one runs.
 *
 * Edit: `PATCH /cockpit/api/tasks/:id` (the existing route the task drawer
 * already uses) with `{ description }`. Gated to `task.status === "backlog"`
 * — once a task leaves backlog an agent may already be executing that
 * description, so editing it mid-flight would silently change the spec under
 * a running build.
 */

import { useCallback, useEffect, useState } from "react";
import { AssignmentLine, assignmentFromMetadata } from "@/components/AssignmentLine";
import { TaskRolesEditor } from "@/components/TaskRolesEditor";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { apiGet, apiSend } from "@/lib/api/client";
import { renderSimpleMarkdown } from "@/lib/simpleMarkdown";
import { shortIdLabel } from "@/lib/shortId";
import type { Approval, DispatchRoute, Task } from "@/lib/types";

/** `approvals.metadata.task_ids` — the full set of tasks a `task_promote` /
 * `task_close_ack` approval fronts (`task_request_promote`/`task_request_close`
 * always write this array, see `(internal agent config)`). The task-context fetch
 * below only ever resolves ONE task (`approval_task_links` `.limit(1)`), so a
 * multi-task card's remaining ids are linked straight from this metadata —
 * no extra fetch needed, they're already on the approval the caller passed in. */
function metaTaskIds(a: Approval): string[] {
  const raw = a.metadata?.task_ids;
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
}

type TaskContextResponse = {
  ok: boolean;
  task: Task | null;
  route?: DispatchRoute | null;
};

export type TaskSpecProps = {
  approval: Approval;
  onResolved?: () => void;
};

/** Approval item_types that can front a task — the only surfaces `TaskSpec`
 * should be mounted on. Kept here (not re-declared at each mount site) so
 * `SwipeDetail` and `ApprovalsList` stay in lockstep. Deliberately excludes
 * `merge_proposal`, which already owns `MergeReview` — the two panels must
 * never both render for the same card. */
export const TASK_SPEC_ITEM_TYPES = new Set([
  "task_promote",
  "wiki_task_proposed",
  "task_close_ack",
]);

export function TaskSpec({ approval }: TaskSpecProps) {
  const drawer = useEntityDrawerOptional();
  const [task, setTask] = useState<Task | null>(null);
  const [route, setRoute] = useState<DispatchRoute | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<TaskContextResponse>(
        `/cockpit/api/approvals/${encodeURIComponent(approval.id)}/task-context`,
      );
      setTask(res.task);
      setRoute(res.route ?? null);
    } catch (e) {
      console.error("TaskSpec.load", e);
      setError(e instanceof Error ? e.message : String(e));
      setTask(null);
      setRoute(null);
    } finally {
      setLoading(false);
    }
  }, [approval.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const assignment = assignmentFromMetadata(approval.metadata);

  // No linked task (or still loading, or the fetch failed) → no spec panel.
  // The assignment line still renders when the card carries its own §8.2
  // block, because "who does this go to" is worth stating even when the
  // task-context fetch found nothing to show.
  if (loading || error || !task) {
    return assignment ? (
      <AssignmentLine
        assignment={assignment}
        route={null}
        task={null}
        itemType={approval.item_type}
      />
    ) : null;
  }

  const descLen = (task.description || "").length;
  const editable = task.status === "backlog";
  // Extra task ids the fetch didn't resolve (a multi-task task_promote/
  // task_close_ack) — link each straight from metadata (§ import note above).
  const extraTaskIds = metaTaskIds(approval).filter((id) => id !== task.id);

  function startEdit() {
    if (!task) return;
    setDraft(task.description || "");
    setEditing(true);
    setExpanded(true);
  }

  function cancelEdit() {
    setEditing(false);
  }

  async function saveEdit() {
    if (!task) return;
    setSaving(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${task.id}`, "PATCH", {
        description: draft,
      });
      setEditing(false);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="task-spec">
      <style>{TASK_SPEC_STYLE}</style>
      <TaskRolesEditor task={task} onChanged={() => void load()} />
      <AssignmentLine
        assignment={assignment}
        route={route}
        task={task}
        itemType={approval.item_type}
      />
      <p className="task-desc task-spec-open-link">
        {/* The short id is the handle the operator can quote back in a message or a PR
            title; openEntity stays on this page (same as entity chips). */}
        {shortIdLabel(task.short_id) ? (
          <span className="mono" style={{ opacity: 0.6, marginRight: 6 }}>
            {shortIdLabel(task.short_id)}
          </span>
        ) : null}
        <button
          type="button"
          className="btn-link"
          onClick={() => drawer?.openEntity("tasks", task.id)}
        >
          Open task in drawer
        </button>
        {extraTaskIds.length ? (
          <span className="task-spec-open-extra">
            {" "}
            +{" "}
            {extraTaskIds.map((id, i) => (
              <span key={id}>
                {i > 0 ? ", " : ""}
                <button
                  type="button"
                  className="btn-link"
                  onClick={() => drawer?.openEntity("tasks", id)}
                >
                  task {i + 2}
                </button>
              </span>
            ))}
          </span>
        ) : null}
      </p>
      <details
        className="task-spec-details"
        open={expanded}
        onToggle={(e) => setExpanded((e.target as HTMLDetailsElement).open)}
      >
        <summary>Task spec — {descLen.toLocaleString()} chars</summary>
        <div className="task-spec-body">
          {error ? <div className="error">{error}</div> : null}
          {editing ? (
            <>
              <textarea
                className="task-spec-textarea"
                rows={14}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                disabled={saving}
              />
              <div className="actions">
                <button
                  type="button"
                  className="btn btn-good"
                  disabled={saving}
                  onClick={() => void saveEdit()}
                >
                  {saving ? "Saving…" : "Save"}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={saving}
                  onClick={cancelEdit}
                >
                  Cancel
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="task-spec-rendered">
                {task.description ? (
                  renderSimpleMarkdown(task.description)
                ) : (
                  <p>(no description)</p>
                )}
              </div>
              {editable ? (
                <div className="actions">
                  <button type="button" className="btn" onClick={startEdit}>
                    Edit
                  </button>
                </div>
              ) : (
                <p className="task-desc task-spec-readonly-reason">
                  {`Read-only — this task is already \`${task.status}\``}
                </p>
              )}
            </>
          )}
        </div>
      </details>
    </div>
  );
}

/** Scoped layout styles, same local-<style> pattern as MergeReview's
 * MERGE_STYLE — uses the app's CSS custom properties so it matches theme. */
const TASK_SPEC_STYLE = `
.task-spec {
  margin-bottom: 0.65rem;
}
.task-spec-open-link {
  margin: 0 0 0.4rem;
  font-size: 0.85rem;
}
.task-spec-open-extra {
  color: var(--muted);
}
.task-spec-details summary {
  cursor: pointer;
  font-size: 0.88rem;
  color: var(--muted);
}
.task-spec-body {
  margin-top: 0.5rem;
}
.task-spec-rendered {
  max-height: 420px;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 0.65rem 0.85rem;
  font-size: 0.85rem;
  line-height: 1.5;
  margin: 0 0 0.5rem;
}
.task-spec-rendered p {
  margin: 0 0 0.6rem;
  white-space: pre-wrap;
  word-break: break-word;
}
.task-spec-rendered p:last-child {
  margin-bottom: 0;
}
.task-spec-rendered .md-heading {
  margin: 0.9rem 0 0.4rem;
  font-size: 0.95rem;
  font-weight: 700;
}
.task-spec-rendered .md-heading:first-child {
  margin-top: 0;
}
.task-spec-rendered .md-list {
  margin: 0 0 0.6rem;
  padding-left: 1.3rem;
}
.task-spec-rendered .md-list li {
  margin-bottom: 0.25rem;
}
.task-spec-rendered .md-code {
  background: var(--bg2);
  border-radius: 3px;
  padding: 0.05rem 0.32rem;
  font-family: var(--mono);
  font-size: 0.82em;
  word-break: break-word;
}
.task-spec-rendered .md-codeblock {
  background: var(--bg2);
  border-radius: var(--radius);
  padding: 0.55rem 0.7rem;
  overflow-x: auto;
  margin: 0 0 0.6rem;
  font-family: var(--mono);
  font-size: 0.8rem;
  white-space: pre;
}
.task-spec-rendered .md-hr {
  border: none;
  border-top: 1px solid var(--line);
  margin: 0.8rem 0;
}
.task-spec-textarea {
  width: 100%;
  min-height: 260px;
  font-size: 0.85rem;
  font-family: inherit;
  margin-bottom: 0.5rem;
  box-sizing: border-box;
}
.task-spec-readonly-reason {
  color: var(--muted);
  font-size: 0.82rem;
  margin: 0;
}
`;
