import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { MAIN_CHAT_STATUS, mainChatId, mainChatTurns, type MainChatTurn } from "@/lib/goose/mainChat";

export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TaskGooseThread = {
  id: string;
  title: string | null;
  status: string;
  status_reason: string | null;
  created_at: string;
  last_activity_at: string;
  /** T#######: the synthetic "Main chat on this task" entry. */
  main?: boolean;
};

/** Main-thread turns tagged to this task, oldest first (T#######). */
export type TaskMainChat = {
  id: string;
  messages: MainChatTurn[];
};

const MISSING = new Set(["42883", "PGRST202", "42P01", "PGRST205"]);

/**
 * GET /cockpit/api/tasks/:id/goose-threads (T#######, Concept A Chats tab).
 *
 * The viewer's OWN Goose threads linked to this task, via
 * `goose_record_threads('tasks', id)` — SECURITY INVOKER, filtered to
 * `user_id = auth.uid()`, on the caller's session (never service role). Goose
 * chats are personal: another user's threads never appear here.
 *
 * T#######: a question typed in this task's Goose bar is saved to the viewer's
 * Main thread (kind = 'main'), which goose_record_threads never returns. Those
 * turns come from goose_history('record', 'tasks', id) — every own message
 * tagged to the task, ANY thread, newest first, max 200 — kept only when they
 * are on the viewer's Main thread (spun-off threads are listed on their own),
 * and surface as one extra entry plus `main_chat.messages`.
 */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const taskId = id.trim().toLowerCase();
  if (!UUID_RE.test(taskId)) return jsonErr("task id must be a uuid", 400);

  const [threadsRes, mainRes, historyRes] = await Promise.all([
    auth.sb.rpc("goose_record_threads", { p_table: "tasks", p_id: taskId }),
    auth.sb
      .from("goose_threads")
      .select("id")
      .eq("kind", "main")
      .eq("user_id", auth.user.id)
      .maybeSingle(),
    auth.sb.rpc("goose_history", {
      p_scope: "record",
      p_context_table: "tasks",
      p_context_id: taskId,
      p_query: null,
      p_before: null,
      p_limit: 200,
    }),
  ]);
  const { data, error } = threadsRes;
  if (error) {
    // Goose not deployed on this env yet: an empty list, not a broken drawer.
    if (MISSING.has(String(error.code))) {
      return jsonOk({
        ok: true,
        threads: [] as TaskGooseThread[],
        main_chat: null as TaskMainChat | null,
        unavailable: true,
      });
    }
    return jsonErr(error.message || "goose_record_threads failed", 500);
  }
  const rows = (Array.isArray(data) ? data : []) as Array<Record<string, unknown>>;
  const threads: TaskGooseThread[] = rows.map((r) => ({
    id: String(r.id),
    title: typeof r.title === "string" ? r.title : null,
    status: String(r.status ?? ""),
    status_reason: typeof r.status_reason === "string" ? r.status_reason : null,
    created_at: String(r.created_at ?? ""),
    last_activity_at: String(r.last_activity_at ?? r.created_at ?? ""),
  }));

  // Main-thread turns tagged to this task. A failed read degrades to "no
  // entry" — it never hides the spun-off threads above.
  let mainChat: TaskMainChat | null = null;
  const mainThreadId =
    !mainRes.error && mainRes.data && typeof (mainRes.data as { id?: unknown }).id === "string"
      ? String((mainRes.data as { id: string }).id)
      : null;
  if (mainThreadId && !historyRes.error) {
    const turns = mainChatTurns(Array.isArray(historyRes.data) ? historyRes.data : [], mainThreadId);
    if (turns.length) {
      const id = mainChatId("tasks", taskId);
      mainChat = { id, messages: turns };
      threads.push({
        id,
        title: "Main chat on this task",
        status: MAIN_CHAT_STATUS,
        status_reason: null,
        created_at: turns[0].created_at,
        last_activity_at: turns[turns.length - 1].created_at,
        main: true,
      });
    }
  }
  threads.sort((a, b) => Date.parse(b.last_activity_at) - Date.parse(a.last_activity_at));
  return jsonOk({ ok: true, threads, main_chat: mainChat });
}
