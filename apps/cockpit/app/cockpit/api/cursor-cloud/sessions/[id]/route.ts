import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import type { CursorCloudSessionRow } from "@/lib/cursorCloudApi";

type TaskBrief = {
  id: string;
  short_id: string | null;
  title: string | null;
  status: string | null;
  project_id: string | null;
};

type WorkItemBrief = {
  id: string;
  short_id: string | null;
  status: string | null;
  session_kind: string | null;
  session_url: string | null;
  project_id: string | null;
};

type ProjectBrief = { id: string; name: string | null };

/** GET /cockpit/api/cursor-cloud/sessions/[id] — owner-scoped session + ladder. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!id) return jsonErr("id required", 400);

  try {
    const { data, error } = await auth.sb.rpc("cursor_cloud_session_get", {
      p_id: id,
    });
    if (error) {
      if (/forbidden/i.test(error.message)) return jsonErr("forbidden", 403);
      throw new Error(error.message);
    }
    if (!data) return jsonErr("not found", 404);
    const session = data as CursorCloudSessionRow;

    let workItem: WorkItemBrief | null = null;
    let task: TaskBrief | null = null;
    let project: ProjectBrief | null = null;

    if (session.work_item_id) {
      const { data: wiRows } = await auth.sb.rpc("work_items_list", {
        p_limit: 1000,
        p_status: null,
      });
      const wi = (
        (wiRows ?? []) as Array<{
          id: string;
          short_id?: string | null;
          status?: string | null;
          session_kind?: string | null;
          session_url?: string | null;
          project_id?: string | null;
        }>
      ).find((r) => r.id === session.work_item_id);
      if (wi) {
        workItem = {
          id: wi.id,
          short_id: wi.short_id ?? null,
          status: wi.status ?? null,
          session_kind: wi.session_kind ?? null,
          session_url: wi.session_url ?? null,
          project_id: wi.project_id ?? null,
        };
      }

      const { data: taskRow } = await auth.sb
        .from("tasks")
        .select("id, short_id, title, status, project_id")
        .eq("work_item_id", session.work_item_id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle<TaskBrief>();
      if (taskRow) task = taskRow;
    }

    const projectId = task?.project_id ?? workItem?.project_id ?? null;
    if (projectId) {
      const { data: proj } = await auth.sb
        .from("projects")
        .select("id, name")
        .eq("id", projectId)
        .maybeSingle<ProjectBrief>();
      project = proj ?? { id: projectId, name: null };
    }

    return jsonOk({
      ok: true,
      session,
      task,
      work_item: workItem,
      project,
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
