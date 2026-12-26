import type { SupabaseClient } from "@supabase/supabase-js";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { resolveHostAllowedDomains } from "@/lib/execution/allowedDomains";
import { listFilesForEntity } from "@/lib/filesAttach";
import { MAIN_CHAT_STATUS, mainChatId, mainChatTurns } from "@/lib/goose/mainChat";
import type {
  DeskDrawerFile,
  DeskDrawerPayload,
  DeskDrawerRoutine,
  DeskDrawerSession,
  DeskDrawerTask,
  DeskDrawerThread,
  DeskHandoffRow,
  DeskKnowledge,
} from "@/lib/desk/drawerA";

export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Most recent work items enriched for the Sessions tab. */
const SESSION_LIMIT = 40;
const FILE_LIMIT = 100;
const CHUNK = 150;

type Row = Record<string, unknown>;

function str(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

function chunks<T>(xs: T[], n = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

function firstUuid(s: string | null): string | null {
  if (!s) return null;
  const m = s.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  return m ? m[0].toLowerCase() : null;
}

/**
 * GET /cockpit/api/projects/:id/drawer — one read for the desk drawer
 * Concept A (T#######). Everything runs on the caller's session (RLS and the
 * SECURITY DEFINER RPCs' own owner checks) — never service role. Each source
 * degrades on its own: a failed read lands in `unavailable[]`, it never
 * blanks the drawer.
 *
 *   project + work items  cockpit_project_detail (ops.work_items by project_id)
 *   sessions               work_items_list(p_ids) for session_kind/claimed_by/ref
 *   runtime names          ops_agent_runtime_list
 *   tasks                  public.tasks where project_id = desk
 *   files                  file_links attached-to on the desk and its tasks
 *   Goose chats            goose_record_threads('projects', desk) + the
 *                          viewer's own threads linked to the desk's tasks
 *                          + Main-thread messages tagged to the desk or its
 *                          tasks (goose_messages, own rows by RLS; T#######)
 *   routines               ops_routines_list plane A where project_id = desk
 *   handoffs / knowledge   desk_page_read(…, 'work' | 'knowledge')
 */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const sb = auth.sb as SupabaseClient;
  const uid = auth.user.id;

  const { id } = await ctx.params;
  const deskId = (id ?? "").trim().toLowerCase();
  if (!UUID_RE.test(deskId)) return jsonErr("id must be a uuid", 400);

  const unavailable: string[] = [];
  const domains = await resolveHostAllowedDomains(sb, uid);
  const allowed = domains.ok ? domains.value : null;
  if (!domains.ok) unavailable.push("allowed_domains");

  const [detailRes, tasksRes, runtimesRes, routinesRes, workRes, knowRes, deskThreadsRes] =
    await Promise.all([
      sb.rpc("cockpit_project_detail", { p_project_id: deskId }),
      sb
        .from("tasks")
        .select(
          "id, short_id, title, status, task_type, created_at, updated_at, completed_at, work_item_id",
        )
        .eq("project_id", deskId)
        .order("updated_at", { ascending: false })
        .limit(2000),
      sb.rpc("ops_agent_runtime_list", {}),
      sb.rpc("ops_routines_list", {}),
      domains.ok
        ? sb.rpc("desk_page_read", {
            p_desk_id: deskId,
            p_section: "work",
            p_cursor: null,
            p_viewer: null,
            p_allowed_domains: allowed,
          })
        : Promise.resolve({ data: null, error: { message: "domains" } }),
      domains.ok
        ? sb.rpc("desk_page_read", {
            p_desk_id: deskId,
            p_section: "knowledge",
            p_cursor: null,
            p_viewer: null,
            p_allowed_domains: allowed,
          })
        : Promise.resolve({ data: null, error: { message: "domains" } }),
      sb.rpc("goose_record_threads", { p_table: "projects", p_id: deskId }),
    ]);

  if (detailRes.error) {
    return jsonErr(detailRes.error.message || "cockpit_project_detail failed", 500);
  }
  const detail = (detailRes.data ?? {}) as Row;
  if (detail.ok === false) {
    return jsonErr(String(detail.error || "not_found"), 404);
  }
  const proj = (detail.project ?? {}) as Row;
  const related = (detail.related ?? {}) as Row;

  // Runtime names.
  const runtimeName = new Map<string, string>();
  if (runtimesRes.error) unavailable.push("ops_agent_runtime_list");
  for (const r of (Array.isArray(runtimesRes.data) ? runtimesRes.data : []) as Row[]) {
    const rid = str(r.id);
    if (rid) runtimeName.set(rid.toLowerCase(), str(r.name) ?? rid.slice(0, 8));
  }

  // Tasks.
  if (tasksRes.error) unavailable.push("tasks");
  const tasks: DeskDrawerTask[] = ((tasksRes.data ?? []) as Row[]).map((t) => ({
    id: String(t.id),
    short_id: str(t.short_id),
    title: str(t.title),
    status: str(t.status),
    task_type: str(t.task_type),
    created_at: str(t.created_at),
    updated_at: str(t.updated_at),
    completed_at: str(t.completed_at),
    work_item_id: str(t.work_item_id),
  }));
  const taskById = new Map(tasks.map((t) => [t.id.toLowerCase(), t]));
  const taskByWorkItem = new Map(
    tasks.filter((t) => t.work_item_id).map((t) => [String(t.work_item_id).toLowerCase(), t]),
  );
  const taskIds = tasks.map((t) => t.id);

  // Sessions: newest work items on this desk, enriched.
  const rawWis = ((Array.isArray(related.work_items) ? related.work_items : []) as Row[])
    .slice()
    .sort((a, b) => Date.parse(String(b.created_at ?? 0)) - Date.parse(String(a.created_at ?? 0)))
    .slice(0, SESSION_LIMIT);
  const wiIds = rawWis.map((w) => String(w.id));
  const enrich = new Map<string, Row>();
  if (wiIds.length) {
    const { data, error } = await sb.rpc("work_items_list", {
      p_limit: wiIds.length,
      p_ids: wiIds,
    });
    if (error) unavailable.push("work_items_list");
    for (const r of (data ?? []) as Row[]) enrich.set(String(r.id), r);
  }
  const sessions: DeskDrawerSession[] = rawWis.map((w) => {
    const wid = String(w.id);
    const e = enrich.get(wid) ?? {};
    const task =
      taskByWorkItem.get(wid.toLowerCase()) ??
      (str(e.source_kind) === "task" ? taskById.get(String(e.source_ref).toLowerCase()) : undefined) ??
      taskById.get(firstUuid(str(e.ref)) ?? "") ??
      null;
    const claimed = str(e.claimed_by);
    return {
      id: wid,
      short_id: str(e.short_id),
      kind: str(e.kind) ?? str(w.kind),
      status: str(e.status) ?? str(w.status),
      session_url: str(e.session_url) ?? str(w.session_url),
      session_kind: str(e.session_kind),
      runtime_name: claimed ? (runtimeName.get(claimed.toLowerCase()) ?? null) : null,
      task_id: task?.id ?? null,
      task_short_id: task?.short_id ?? null,
      task_title: task?.title ?? null,
      created_at: str(e.created_at) ?? str(w.created_at),
      updated_at: str(e.updated_at) ?? str(w.updated_at),
      claimed_at: str(e.claimed_at),
    };
  });

  // Files: desk attachments + attachments on the desk's tasks.
  const files: DeskDrawerFile[] = [];
  try {
    const deskFiles = await listFilesForEntity(sb, uid, "project", deskId, FILE_LIMIT);
    for (const f of deskFiles) {
      if (f.link_kind !== "attached-to") continue;
      files.push({
        link_id: f.link_id,
        file_id: f.file_id,
        file_name: f.file_name,
        size_bytes: f.size_bytes,
        mime_type: f.mime_type,
        linked_at: f.linked_at,
        entity_type: "project",
        task_id: null,
        task_short_id: null,
      });
    }
  } catch {
    unavailable.push("files:project");
  }
  for (const ids of chunks(taskIds)) {
    const { data, error } = await sb
      .from("file_links")
      .select(
        "id, entity_id, link_kind, created_at, files!inner(id, file_name, mime_type, size_bytes, metadata, owner_user_id)",
      )
      .eq("entity_type", "task")
      .eq("link_kind", "attached-to")
      .in("entity_id", ids)
      .eq("files.owner_user_id", uid)
      .order("created_at", { ascending: false })
      .limit(FILE_LIMIT);
    if (error) {
      unavailable.push("files:tasks");
      break;
    }
    for (const link of (data ?? []) as Row[]) {
      const raw = link.files as Row | Row[] | undefined;
      const f = Array.isArray(raw) ? raw[0] : raw;
      if (!f) continue;
      const meta = (f.metadata as Row | null) ?? {};
      if ((meta.state ?? "ready") !== "ready") continue;
      const task = taskById.get(String(link.entity_id).toLowerCase()) ?? null;
      files.push({
        link_id: String(link.id),
        file_id: String(f.id),
        file_name: String(f.file_name),
        size_bytes: Number(f.size_bytes ?? 0),
        mime_type: str(f.mime_type),
        linked_at: String(link.created_at),
        entity_type: "task",
        task_id: task?.id ?? null,
        task_short_id: task?.short_id ?? null,
      });
    }
  }
  files.sort((a, b) => Date.parse(b.linked_at) - Date.parse(a.linked_at));
  files.splice(FILE_LIMIT);

  // Goose chats: viewer-only (goose_record_threads filters user_id = auth.uid()).
  const threads: DeskDrawerThread[] = [];
  const seen = new Set<string>();
  const pushThread = (r: Row, taskId: string | null) => {
    const tid = String(r.id);
    if (seen.has(tid)) return;
    if (str(r.kind) && r.kind !== "thread") return;
    if (str(r.user_id) && String(r.user_id) !== uid) return;
    seen.add(tid);
    const task = taskId ? (taskById.get(taskId.toLowerCase()) ?? null) : null;
    threads.push({
      id: tid,
      title: str(r.title),
      status: String(r.status ?? ""),
      last_activity_at: String(r.last_activity_at ?? r.created_at ?? ""),
      created_at: String(r.created_at ?? ""),
      task_id: task?.id ?? null,
      task_short_id: task?.short_id ?? null,
    });
  };
  if (deskThreadsRes.error) {
    if (deskThreadsRes.error.code !== "42883" && deskThreadsRes.error.code !== "PGRST202") {
      unavailable.push("goose_record_threads");
    }
  } else {
    for (const r of (deskThreadsRes.data ?? []) as Row[]) pushThread(r, null);
  }
  if (!deskThreadsRes.error && taskIds.length) {
    const THREAD_COLS = "id, kind, user_id, title, status, last_activity_at, created_at, context_table, context_id";
    try {
      const linkTask = new Map<string, string>();
      for (const ids of chunks(taskIds)) {
        const [ctxRes, linkRes] = await Promise.all([
          sb
            .from("goose_threads")
            .select(THREAD_COLS)
            .eq("kind", "thread")
            .eq("user_id", uid)
            .eq("context_table", "tasks")
            .in("context_id", ids)
            .order("last_activity_at", { ascending: false })
            .limit(50),
          sb
            .from("goose_thread_links")
            .select("thread_id, link_id")
            .eq("user_id", uid)
            .in("link_id", ids)
            .limit(200),
        ]);
        if (ctxRes.error || linkRes.error) throw new Error("goose task threads");
        for (const r of (ctxRes.data ?? []) as Row[]) pushThread(r, str(r.context_id));
        for (const l of (linkRes.data ?? []) as Row[]) {
          const t = String(l.thread_id);
          if (!seen.has(t) && !linkTask.has(t)) linkTask.set(t, String(l.link_id));
        }
      }
      for (const ids of chunks([...linkTask.keys()])) {
        const { data, error } = await sb
          .from("goose_threads")
          .select(THREAD_COLS)
          .eq("kind", "thread")
          .eq("user_id", uid)
          .in("id", ids);
        if (error) throw new Error("goose linked threads");
        for (const r of (data ?? []) as Row[]) pushThread(r, linkTask.get(String(r.id)) ?? null);
      }
    } catch {
      unavailable.push("goose:task_threads");
    }
  }
  // T#######: questions asked from a desk's or task's Goose bar land on the
  // viewer's Main thread (kind = 'main'), which goose_record_threads never
  // returns. One entry for the desk's own Main-thread messages (with its turns,
  // so the drawer can show them) and one per task that has any, read straight
  // from goose_messages on the caller's session (RLS: own rows only) in the
  // same id chunks as above — never one goose_history call per task.
  if (!deskThreadsRes.error) {
    const MSG_COLS = "id, thread_id, role, kind, content, parts, context_id, created_at";
    try {
      const mainRes = await sb
        .from("goose_threads")
        .select("id")
        .eq("kind", "main")
        .eq("user_id", uid)
        .maybeSingle();
      if (mainRes.error) throw new Error("goose main thread");
      const mainId = mainRes.data ? String((mainRes.data as Row).id) : null;
      if (mainId) {
        const deskMsgs = await sb
          .from("goose_messages")
          .select(MSG_COLS)
          .eq("user_id", uid)
          .eq("thread_id", mainId)
          .eq("context_table", "projects")
          .eq("context_id", deskId)
          .in("kind", ["text", "voice"])
          .order("created_at", { ascending: false })
          .limit(200);
        if (deskMsgs.error) throw new Error("goose desk messages");
        const deskTurns = mainChatTurns((deskMsgs.data ?? []) as Row[], mainId);
        if (deskTurns.length) {
          threads.push({
            id: mainChatId("projects", deskId),
            title: "Main chat on this desk",
            status: MAIN_CHAT_STATUS,
            last_activity_at: deskTurns[deskTurns.length - 1].created_at,
            created_at: deskTurns[0].created_at,
            task_id: null,
            task_short_id: null,
            main: true,
            messages: deskTurns,
          });
        }
        const perTask = new Map<string, { first: string; last: string }>();
        for (const ids of chunks(taskIds)) {
          const { data, error } = await sb
            .from("goose_messages")
            .select(MSG_COLS)
            .eq("user_id", uid)
            .eq("thread_id", mainId)
            .eq("context_table", "tasks")
            .in("context_id", ids)
            .in("kind", ["text", "voice"])
            .order("created_at", { ascending: false })
            .limit(1000);
          if (error) throw new Error("goose task messages");
          const rows = (data ?? []) as Row[];
          const taskOf = new Map(rows.map((r) => [String(r.id), String(r.context_id ?? "").toLowerCase()]));
          for (const turn of mainChatTurns(rows, mainId)) {
            const tid = taskOf.get(turn.id) ?? "";
            if (!tid) continue;
            const cur = perTask.get(tid);
            if (!cur) perTask.set(tid, { first: turn.created_at, last: turn.created_at });
            else {
              if (turn.created_at < cur.first) cur.first = turn.created_at;
              if (turn.created_at > cur.last) cur.last = turn.created_at;
            }
          }
        }
        for (const [tid, span] of perTask) {
          const task = taskById.get(tid);
          if (!task) continue;
          threads.push({
            id: mainChatId("tasks", task.id),
            title: `Main chat on ${task.short_id || "task"}`,
            status: MAIN_CHAT_STATUS,
            last_activity_at: span.last,
            created_at: span.first,
            task_id: task.id,
            task_short_id: task.short_id,
            main: true,
          });
        }
      }
    } catch {
      unavailable.push("goose:main_chats");
    }
  }
  threads.sort((a, b) => Date.parse(b.last_activity_at) - Date.parse(a.last_activity_at));

  // Routines (admin-only read; a non-admin simply sees none).
  const routines: DeskDrawerRoutine[] = [];
  if (routinesRes.error) {
    unavailable.push("ops_routines_list");
  } else {
    const planeA = ((routinesRes.data as Row | null)?.plane_a ?? []) as Row[];
    for (const r of Array.isArray(planeA) ? planeA : []) {
      if (String(r.project_id ?? "").toLowerCase() !== deskId) continue;
      routines.push({
        name: String(r.name),
        enabled: r.enabled === true,
        trigger_mode: str(r.trigger_mode),
        schedule_cron: str(r.schedule_cron),
        runtime_name: str(r.runtime_name),
        last_run_at: str(r.last_run_at),
        last_run_status: str(r.last_run_status),
      });
    }
    routines.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
  }

  // Handoffs + knowledge (desk_page_read).
  const workData = (workRes.error ? null : workRes.data) as Row | null;
  if (workRes.error && domains.ok) unavailable.push("desk_page_read:work");
  const knowData = (knowRes.error ? null : knowRes.data) as Row | null;
  if (knowRes.error && domains.ok) unavailable.push("desk_page_read:knowledge");

  const parent = proj.parent as Row | null | undefined;
  const defaultRuntime = str(proj.default_runtime_id);

  const payload: DeskDrawerPayload = {
    ok: true,
    project: {
      id: deskId,
      name: str(proj.name),
      project_type: str(proj.project_type),
      status: str(proj.status),
      domain: str(proj.domain),
      summary: str(proj.summary),
      owner_user_id: str(proj.owner_user_id),
      parent: parent && str(parent.id) ? { id: String(parent.id), name: str(parent.name) } : null,
      default_runtime_name: defaultRuntime
        ? (runtimeName.get(defaultRuntime.toLowerCase()) ?? null)
        : null,
      dispatch_mode: str(proj.dispatch_mode),
    },
    tasks,
    sessions,
    files,
    threads,
    routines,
    work: {
      waiting_on_others: (Array.isArray(workData?.waiting_on_others)
        ? workData.waiting_on_others
        : []) as DeskHandoffRow[],
      owed_to_others: (Array.isArray(workData?.owed_to_others)
        ? workData.owed_to_others
        : []) as DeskHandoffRow[],
    },
    knowledge: {
      pinned: (Array.isArray(knowData?.pinned) ? knowData.pinned : []) as DeskKnowledge["pinned"],
      decisions: (Array.isArray(knowData?.decisions)
        ? knowData.decisions
        : []) as DeskKnowledge["decisions"],
      scratchpad: (knowData?.scratchpad ?? null) as DeskKnowledge["scratchpad"],
      notes: (Array.isArray(knowData?.notes) ? knowData.notes : []) as DeskKnowledge["notes"],
    },
    unavailable,
  };
  return jsonOk(payload);
}
