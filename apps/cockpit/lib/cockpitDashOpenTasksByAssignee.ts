/**
 * Open tasks rolled up by assignee (user or agent_runtime).
 * Delivery band companion to projects-with-open-tasks.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { OWNER_LABEL } from "@/lib/actorLabel";
import { listAgentRuntimes } from "@/lib/cbmain";
import type { DashCountItems } from "@/lib/cockpitDash";
import { OWNER_USER_ID } from "@/lib/types";

export type DashOpenTasksByAssignee = {
  assignee_key: string;
  assignee_type: "user" | "agent_runtime" | "unknown";
  assignee_id: string;
  assignee_name: string;
  open_count: number;
};

function labelUser(assigneeId: string): string {
  if (assigneeId === OWNER_USER_ID) return OWNER_LABEL;
  return `User ${assigneeId.slice(0, 8)}`;
}

export async function loadOpenTasksByAssignee(
  sb: SupabaseClient,
  opts: {
    domain?: string | null;
    limit?: number;
  } = {},
): Promise<DashCountItems<DashOpenTasksByAssignee>> {
  const limit = opts.limit ?? 12;
  const domain =
    opts.domain && opts.domain !== "all" ? opts.domain : null;

  let q = sb
    .from("tasks")
    .select("id, assignee_type, assignee_id, domain, status, metadata")
    .in("status", ["backlog", "todo", "doing", "qa", "review", "stuck"])
    .limit(500);

  if (domain) q = q.eq("domain", domain);

  const { data: tasks, error } = await q;
  if (error) throw new Error(error.message || "tasks by assignee failed");

  const open = (tasks ?? []).filter((t) => {
    if (isMetaArchived(t.metadata)) return false;
    if (typeof t.assignee_id !== "string" || !t.assignee_id) return false;
    return true;
  });

  const counts = new Map<
    string,
    { assignee_type: string; assignee_id: string; open_count: number }
  >();
  for (const t of open) {
    const type = String(t.assignee_type || "unknown");
    const id = String(t.assignee_id);
    const key = `${type}:${id}`;
    const prev = counts.get(key);
    if (prev) prev.open_count += 1;
    else counts.set(key, { assignee_type: type, assignee_id: id, open_count: 1 });
  }

  const runtimes = await listAgentRuntimes(sb, { includeDisabled: true });
  const runtimeName = new Map(runtimes.map((r) => [r.id, r.name]));

  const rows: DashOpenTasksByAssignee[] = [...counts.entries()].map(
    ([key, v]) => {
      const kind =
        v.assignee_type === "user" || v.assignee_type === "agent_runtime"
          ? v.assignee_type
          : "unknown";
      let name: string;
      if (kind === "agent_runtime") {
        name = runtimeName.get(v.assignee_id) || `Agent ${v.assignee_id.slice(0, 8)}`;
      } else if (kind === "user") {
        name = labelUser(v.assignee_id);
      } else {
        name = `${v.assignee_type} ${v.assignee_id.slice(0, 8)}`;
      }
      return {
        assignee_key: key,
        assignee_type: kind,
        assignee_id: v.assignee_id,
        assignee_name: name,
        open_count: v.open_count,
      };
    },
  );

  rows.sort((a, b) => b.open_count - a.open_count || a.assignee_name.localeCompare(b.assignee_name));

  return { count: rows.length, items: rows.slice(0, limit) };
}

function isMetaArchived(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== "object") return false;
  const archived = (metadata as { archived?: unknown }).archived;
  return archived === true || archived === "true";
}
