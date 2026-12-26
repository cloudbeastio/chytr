import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

type MentionRow = {
  activity_id: string;
  status: string;
  created_at: string;
};

type ActivityRow = {
  id: string;
  type: string | null;
  source: string | null;
  occurred_at: string | null;
  summary: string | null;
  quality_class: string | null;
  work_type: string | null;
};

export type TaskActivityItem = {
  id: string;
  type: string;
  source: string | null;
  occurred_at: string | null;
  summary: string | null;
  quality_class: string | null;
  work_type: string | null;
  mention_status: string;
};

/**
 * GET /cockpit/api/tasks/[id]/activities
 *
 * A task has no FK-typed activity_*_links table (unlike account/contact/deal/
 * project/campaign — see activity_links_v) — it is linked via the generic
 * `mentions` table (`entity_type = 'task'`, `entity_id = <task id>`), the
 * same mechanism `mention_add` writes for any activity a Notion/meeting/note
 * run mentions this task in. Rejected mentions are excluded — a rejected
 * mention was resolved as NOT actually about this task.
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
    const { data: mentionRows, error: mentionErr } = await auth.sb
      .from("mentions")
      .select("activity_id, status, created_at")
      .eq("entity_type", "task")
      .eq("entity_id", id)
      .neq("status", "rejected")
      .order("created_at", { ascending: false })
      .limit(200);
    if (mentionErr) throw new Error(mentionErr.message);

    const mentions = (mentionRows ?? []) as MentionRow[];
    if (mentions.length === 0) {
      return jsonOk({ ok: true, activities: [] as TaskActivityItem[] });
    }

    const statusByActivity = new Map<string, string>();
    for (const m of mentions) {
      // A single activity can be mentioned more than once against the same
      // task (e.g. re-observed); keep the newest mention's status.
      if (!statusByActivity.has(m.activity_id)) {
        statusByActivity.set(m.activity_id, m.status);
      }
    }
    const activityIds = [...statusByActivity.keys()];

    const { data: activityRows, error: activityErr } = await auth.sb
      .from("activities")
      .select("id, type, source, occurred_at, summary, quality_class, work_type")
      .in("id", activityIds);
    if (activityErr) throw new Error(activityErr.message);

    const byId = new Map(
      ((activityRows ?? []) as ActivityRow[]).map((a) => [a.id, a]),
    );

    const activities: TaskActivityItem[] = activityIds
      .map((aid) => {
        const a = byId.get(aid);
        if (!a) return null;
        return {
          id: a.id,
          type: a.type || "activity",
          source: a.source,
          occurred_at: a.occurred_at,
          summary: a.summary,
          quality_class: a.quality_class,
          work_type: a.work_type,
          mention_status: statusByActivity.get(aid) || "observed",
        };
      })
      .filter((a): a is TaskActivityItem => a !== null)
      .sort((a, b) => {
        const ta = a.occurred_at ? Date.parse(a.occurred_at) : 0;
        const tb = b.occurred_at ? Date.parse(b.occurred_at) : 0;
        return tb - ta;
      });

    return jsonOk({ ok: true, activities });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
