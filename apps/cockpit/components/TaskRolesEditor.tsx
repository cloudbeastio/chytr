"use client";

/**
 * Assignee / QA (verifier) / Reviewer for the task an approval card fronts (T#######).
 * Shown prominently and editable inline so the operator can fix who runs, reviews and
 * verifies a task before he clicks approve. Options mirror TaskEditForm (the operator +
 * agent runtimes); saves go through PATCH /cockpit/api/tasks/:id.
 * Assignee is only editable on backlog/todo (a live claim is bound to it);
 * reviewer and verifier are editable at any status.
 */

import { useEffect, useState } from "react";
import { apiGet, apiSend } from "@/lib/api/client";
import type { AgentRuntime } from "@/lib/cbmain";
import { OWNER_USER_ID, type Task } from "@/lib/types";

type Role = "assignee" | "reviewer" | "verifier";

function keyOf(type?: string | null, id?: string | null): string {
  return type && id ? `${type}:${id}` : "";
}

export function TaskRolesEditor({
  task,
  onChanged,
}: {
  task: Task;
  onChanged?: () => void;
}) {
  const [runtimes, setRuntimes] = useState<AgentRuntime[]>([]);
  const [busy, setBusy] = useState<Role | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void apiGet<{ runtimes: AgentRuntime[] }>("/cockpit/api/runtimes")
      .then((res) => {
        if (!cancelled) setRuntimes(res.runtimes || []);
      })
      .catch(() => {
        if (!cancelled) setRuntimes([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function save(role: Role, value: string) {
    setBusy(role);
    setError(null);
    try {
      const [type, id] = value ? value.split(":") : [null, null];
      await apiSend(`/cockpit/api/tasks/${task.id}`, "PATCH", {
        [`${role}_type`]: type,
        [`${role}_id`]: id,
      });
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const assigneeEditable = task.status === "backlog" || task.status === "todo";
  const rows: { role: Role; label: string; value: string; locked?: boolean; clearable: boolean }[] = [
    {
      role: "assignee",
      label: "Assignee",
      value: keyOf(task.assignee_type, task.assignee_id),
      locked: !assigneeEditable,
      clearable: false,
    },
    { role: "verifier", label: "QA", value: keyOf(task.verifier_type, task.verifier_id), clearable: true },
    { role: "reviewer", label: "Reviewer", value: keyOf(task.reviewer_type, task.reviewer_id), clearable: true },
  ];

  return (
    <div className="task-roles">
      <style>{ROLES_STYLE}</style>
      {rows.map((r) => {
        const known =
          !r.value ||
          r.value === `user:${OWNER_USER_ID}` ||
          runtimes.some((rt) => r.value === `agent_runtime:${rt.id}`);
        return (
          <label key={r.role} className="task-role">
            <span className="task-role-label">{r.label}</span>
            <select
              value={r.value}
              disabled={busy !== null || r.locked}
              title={r.locked ? "Assignee is locked once the task is past todo" : undefined}
              onChange={(e) => void save(r.role, e.target.value)}
            >
              {r.clearable ? <option value="">None</option> : null}
              <option value={`user:${OWNER_USER_ID}`}>Me (the operator)</option>
              {runtimes.map((rt) => (
                <option key={rt.id} value={`agent_runtime:${rt.id}`}>
                  {rt.name} ({rt.runtime})
                </option>
              ))}
              {!known ? <option value={r.value}>{r.value.split(":")[1]?.slice(0, 8)}…</option> : null}
            </select>
          </label>
        );
      })}
      {error ? <div className="error">{error}</div> : null}
    </div>
  );
}

const ROLES_STYLE = `
.task-roles {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  margin: 8px 0;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border, #2a2a2a);
  background: var(--panel-2, rgba(255,255,255,0.03));
  font-size: 13px;
}
.task-role { display: flex; flex-direction: column; gap: 2px; min-width: 150px; flex: 1; }
.task-role-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; opacity: 0.7; }
.task-roles .error { flex-basis: 100%; }
`;
