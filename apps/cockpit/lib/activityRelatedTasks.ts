/**
 * T####### — the tasks a meeting (activity) lists in its drawer.
 *
 * Two sources, merged into one row per task:
 * - `task_links` (link_type in TASK_LINK_ALIASES.activities, link_id = the
 *   activity id) — the edge a meeting follow-up task carries since T#######.
 *   A linked task is shown with mention_status "linked".
 * - `mentions` (entity_type='task', activity_id = the activity) — the older
 *   observed/confirmed mention edge. Rejected mentions stay hidden unless the
 *   task is also linked (then it shows as "linked").
 *
 * Pure: no `@/` imports, no Next.js, so tests import it directly. The caller
 * passes the signed-in user's Supabase client, so RLS decides which tasks
 * come back.
 */
import { TASK_LINK_ALIASES } from "./relationRegistry.ts";

/** Max rows read per source, and max tasks returned. */
export const ACTIVITY_TASK_ROW_LIMIT = 200;

export const LINKED_STATUS = "linked";

export type ActivityRelatedTask = {
  id: string;
  short_id: string | null;
  title: string;
  status: string | null;
  mention_status: string;
};

type MentionRow = { entity_id: string; status: string; created_at: string };
type LinkRow = { task_id: string };
type TaskRow = {
  id: string;
  short_id: string | null;
  title: string | null;
  status: string | null;
  created_at?: string | null;
};

// Minimal structural type for the bits of the Supabase query builder we use,
// so a fake client can stand in for it in tests.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sb = { from: (table: string) => any };

const ACTIVITY_LINK_TYPES = TASK_LINK_ALIASES.activities ?? ["activity"];

export async function loadActivityTasks(
  sb: Sb,
  activityId: string,
): Promise<ActivityRelatedTask[]> {
  const [mentionRes, linkRes] = await Promise.all([
    sb
      .from("mentions")
      .select("entity_id, status, created_at")
      .eq("entity_type", "task")
      .eq("activity_id", activityId)
      .order("created_at", { ascending: false })
      .limit(ACTIVITY_TASK_ROW_LIMIT),
    sb
      .from("task_links")
      .select("task_id")
      .in("link_type", ACTIVITY_LINK_TYPES)
      .eq("link_id", activityId)
      .limit(ACTIVITY_TASK_ROW_LIMIT),
  ]);
  if (mentionRes.error) throw new Error(mentionRes.error.message);
  if (linkRes.error) throw new Error(linkRes.error.message);

  const linked = new Set<string>(
    ((linkRes.data ?? []) as LinkRow[])
      .map((l) => l.task_id)
      .filter((v): v is string => typeof v === "string" && v.length > 0),
  );

  // Newest mention's status per task (a task can be re-observed).
  const mentionStatus = new Map<string, string>();
  for (const m of (mentionRes.data ?? []) as MentionRow[]) {
    if (!m.entity_id || mentionStatus.has(m.entity_id)) continue;
    mentionStatus.set(m.entity_id, m.status);
  }

  const statusByTask = new Map<string, string>();
  for (const tid of linked) statusByTask.set(tid, LINKED_STATUS);
  for (const [tid, st] of mentionStatus) {
    if (statusByTask.has(tid)) continue; // linked wins
    if (st === "rejected") continue; // rejected and not linked: hidden
    statusByTask.set(tid, st || "observed");
  }
  if (statusByTask.size === 0) return [];

  const taskIds = [...statusByTask.keys()];
  const { data: taskRows, error: taskErr } = await sb
    .from("tasks")
    .select("id, short_id, title, status, created_at")
    .in("id", taskIds);
  if (taskErr) throw new Error(taskErr.message);

  const byId = new Map(((taskRows ?? []) as TaskRow[]).map((t) => [t.id, t]));
  const mentionOrder = new Map([...mentionStatus.keys()].map((tid, i) => [tid, i]));

  const rows = taskIds
    .map((tid) => byId.get(tid))
    .filter((t): t is TaskRow => !!t);

  // Linked tasks first (newest task first), then mention-only tasks in
  // newest-mention order.
  rows.sort((a, b) => {
    const al = linked.has(a.id) ? 0 : 1;
    const bl = linked.has(b.id) ? 0 : 1;
    if (al !== bl) return al - bl;
    if (al === 0) return String(b.created_at ?? "").localeCompare(String(a.created_at ?? ""));
    return (mentionOrder.get(a.id) ?? 0) - (mentionOrder.get(b.id) ?? 0);
  });

  return rows.slice(0, ACTIVITY_TASK_ROW_LIMIT).map((t) => ({
    id: t.id,
    short_id: t.short_id,
    title: t.title || "(untitled task)",
    status: t.status,
    mention_status: statusByTask.get(t.id) || "observed",
  }));
}
