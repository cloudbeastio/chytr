/**
 * T####### — task_get work_items[]: the shape MCP callers get for every work item on a
 * task (and its escalation subtasks). The rows come from the SECURITY DEFINER read
 * public.task_work_items (ops.work_items + ops.work_item_prs + github_pull_requests.state);
 * this file only normalizes them so the contract is stable and unit-tested.
 *
 * Pure — no Deno/npm imports — so node tests import it directly.
 */

export type TaskWorkItemRole = "build" | "qa" | "review" | "escalation" | "message" | string;

export type TaskWorkItemPr = {
  repo: string | null;
  number: number | null;
  url: string | null;
  role: string | null;
  state: string;
};

export type TaskWorkItemEntry = {
  id: string;
  short_id: string | null;
  kind: string;
  role: TaskWorkItemRole;
  task_id: string | null;
  task_short_id: string | null;
  via_escalation: boolean;
  runtime_id: string | null;
  runtime_name: string | null;
  status: string;
  open: boolean;
  claimed_at: string | null;
  ended_at: string | null;
  created_at: string | null;
  session_url: string | null;
  session_kind: string | null;
  prs: TaskWorkItemPr[];
};

/** Same mapping as public.work_item_role (migration 20261208041000). */
export function workItemRole(kind: string | null | undefined, taskType?: string | null): TaskWorkItemRole {
  const k = kind ?? "";
  if (k === "task" || k === "task-fix" || k === "build") {
    return taskType === "escalation" ? "escalation" : "build";
  }
  if (k === "task-qa" || k === "task-verify") return "qa";
  if (k === "task-review") return "review";
  if (k === "cos-escalation") return "escalation";
  if (k === "task-message") return "message";
  return k || "unknown";
}

const OPEN = new Set(["pending", "claimed", "running"]);
const s = (v: unknown): string | null => (typeof v === "string" && v.length ? v : null);

/** Normalize public.task_work_items rows; newest first. Tolerates a null/odd payload. */
export function shapeTaskWorkItems(raw: unknown): TaskWorkItemEntry[] {
  const rows = Array.isArray(raw) ? raw : [];
  const out: TaskWorkItemEntry[] = [];
  for (const r of rows) {
    if (!r || typeof r !== "object") continue;
    const w = r as Record<string, unknown>;
    const id = s(w.id);
    if (!id) continue;
    const kind = s(w.kind) ?? "unknown";
    const status = s(w.status) ?? "unknown";
    const prs = (Array.isArray(w.prs) ? w.prs : [])
      .filter((p): p is Record<string, unknown> => !!p && typeof p === "object")
      .map((p) => {
        const n = Number(p.number);
        return {
          repo: s(p.repo),
          number: Number.isFinite(n) && n > 0 ? n : null,
          url: s(p.url),
          role: s(p.role),
          state: s(p.state) ?? "unknown",
        };
      });
    out.push({
      id,
      short_id: s(w.short_id),
      kind,
      role: s(w.role) ?? workItemRole(kind),
      task_id: s(w.task_id),
      task_short_id: s(w.task_short_id),
      via_escalation: w.via_escalation === true,
      runtime_id: s(w.runtime_id),
      runtime_name: s(w.runtime_name),
      status,
      open: typeof w.open === "boolean" ? w.open : OPEN.has(status),
      claimed_at: s(w.claimed_at),
      ended_at: s(w.ended_at),
      created_at: s(w.created_at),
      session_url: s(w.session_url),
      session_kind: s(w.session_kind),
      prs,
    });
  }
  return out.sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
}
