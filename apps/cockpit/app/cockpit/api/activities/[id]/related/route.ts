import type { SupabaseClient } from "@supabase/supabase-js";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

type Sb = SupabaseClient;

type MentionRow = {
  entity_id: string;
  status: string;
  created_at: string;
};

type TaskRow = {
  id: string;
  short_id: string | null;
  title: string | null;
  status: string | null;
};

type ContactRow = {
  id: string;
  full_name: string | null;
  email: string | null;
};

type NamedRow = {
  id: string;
  name: string | null;
};

export type ActivityRelatedTask = {
  id: string;
  short_id: string | null;
  title: string;
  status: string | null;
  mention_status: string;
};

export type ActivityRelatedNamed = {
  id: string;
  name: string;
};

export type ActivityRelatedPayload = {
  tasks: ActivityRelatedTask[];
  contacts: ActivityRelatedNamed[];
  accounts: ActivityRelatedNamed[];
  projects: ActivityRelatedNamed[];
};

/**
 * GET /cockpit/api/activities/[id]/related
 *
 * All related items for one activity, by type:
 * - tasks: via the generic `mentions` table (entity_type='task') — same
 *   mechanism TaskActivities.tsx reads in the reverse direction (see
 *   apps/cockpit/app/cockpit/api/tasks/[id]/activities/route.ts). A task has
 *   no typed activity_*_links row.
 * - contacts / accounts / projects: via the typed `activity_contact_links` /
 *   `activity_account_links` / `activity_project_links` FK tables (same
 *   tables cbmainOps.ts's ACTIVITY_LINKS map reads in the entity->activity
 *   direction, just filtered by activity_id here instead of the entity FK).
 *
 * Every section returns [] (not an error) when the activity has no rows of
 * that type — the drawer renders an explicit empty state per section.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!id) return jsonErr("id required", 400);

  try {
    const [tasks, contacts, accounts, projects] = await Promise.all([
      loadTasks(auth.sb, id),
      loadNamed(auth.sb, id, "activity_contact_links", "contact_id", "contacts", "full_name"),
      loadNamed(auth.sb, id, "activity_account_links", "account_id", "accounts", "name"),
      loadNamed(auth.sb, id, "activity_project_links", "project_id", "projects", "name"),
    ]);

    const payload: ActivityRelatedPayload = { tasks, contacts, accounts, projects };
    return jsonOk({ ok: true, ...payload });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

async function loadTasks(
  sb: Sb,
  activityId: string,
): Promise<ActivityRelatedTask[]> {
  const { data: mentionRows, error: mentionErr } = await sb
    .from("mentions")
    .select("entity_id, status, created_at")
    .eq("entity_type", "task")
    .eq("activity_id", activityId)
    .neq("status", "rejected")
    .order("created_at", { ascending: false })
    .limit(200);
  if (mentionErr) throw new Error(mentionErr.message);

  const mentions = (mentionRows ?? []) as MentionRow[];
  if (mentions.length === 0) return [];

  const statusByTask = new Map<string, string>();
  for (const m of mentions) {
    // Keep the newest mention's status per task (a task can be re-observed).
    if (!statusByTask.has(m.entity_id)) {
      statusByTask.set(m.entity_id, m.status);
    }
  }
  const taskIds = [...statusByTask.keys()];

  const { data: taskRows, error: taskErr } = await sb
    .from("tasks")
    .select("id, short_id, title, status")
    .in("id", taskIds);
  if (taskErr) throw new Error(taskErr.message);

  const byId = new Map(((taskRows ?? []) as TaskRow[]).map((t) => [t.id, t]));

  return taskIds
    .map((tid) => {
      const t = byId.get(tid);
      if (!t) return null;
      return {
        id: t.id,
        short_id: t.short_id,
        title: t.title || "(untitled task)",
        status: t.status,
        mention_status: statusByTask.get(tid) || "observed",
      };
    })
    .filter((t): t is ActivityRelatedTask => t !== null);
}

async function loadNamed(
  sb: Sb,
  activityId: string,
  linkTable: string,
  fkCol: string,
  entityTable: string,
  nameCol: "name" | "full_name",
): Promise<ActivityRelatedNamed[]> {
  const { data: linkRows, error: linkErr } = await sb
    .from(linkTable)
    .select(fkCol)
    .eq("activity_id", activityId)
    .limit(200);
  if (linkErr) throw new Error(linkErr.message);

  const ids = [
    ...new Set(
      ((linkRows ?? []) as unknown as Array<Record<string, unknown>>)
        .map((r) => r[fkCol])
        .filter((v): v is string => typeof v === "string" && v.length > 0),
    ),
  ];
  if (ids.length === 0) return [];

  const select = nameCol === "full_name" ? "id, full_name, email" : "id, name";
  const { data: rows, error: rowErr } = await sb
    .from(entityTable)
    .select(select)
    .in("id", ids);
  if (rowErr) throw new Error(rowErr.message);

  return ids
    .map((rid) => {
      const row = ((rows ?? []) as unknown as Array<ContactRow | NamedRow>).find(
        (r) => r.id === rid,
      );
      if (!row) return null;
      const name =
        nameCol === "full_name"
          ? (row as ContactRow).full_name || (row as ContactRow).email || "(unnamed)"
          : (row as NamedRow).name || "(unnamed)";
      return { id: rid, name };
    })
    .filter((r): r is ActivityRelatedNamed => r !== null);
}
