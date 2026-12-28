import type { SupabaseClient } from "@supabase/supabase-js";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import {
  loadActivityTasks,
  type ActivityRelatedTask,
} from "@/lib/activityRelatedTasks";

type Sb = SupabaseClient;

type ContactRow = {
  id: string;
  full_name: string | null;
  email: string | null;
};

type NamedRow = {
  id: string;
  name: string | null;
};

export type { ActivityRelatedTask };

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
 * - tasks: `task_links` (link_type='activity', link_id = this activity — the
 *   edge meeting follow-up tasks carry since T#######) merged with the
 *   generic `mentions` table (entity_type='task'), one row per task. See
 *   lib/activityRelatedTasks.ts (T#######).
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
      loadActivityTasks(auth.sb, id),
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
