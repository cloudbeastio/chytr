import { jsonErr, jsonOk, readJson, requireAdmin, requireUser } from "@/lib/api/http";
import { listTaskMessages } from "@/lib/cbmain";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** GET /cockpit/api/tasks/:id/messages — read-only message thread (T#######). */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  try {
    const messages = await listTaskMessages(auth.sb, id);
    return jsonOk({ ok: true, messages });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

/**
 * POST /cockpit/api/tasks/:id/messages — the task drawer's "Message agent" box
 * (T#######). Body `{ target_type: "work_item" | "task", target, body, urgency? }`.
 * Goes through `cockpit_message_send` → `message_send` (T#######, skill
 * work-item-messaging): routed to the session holding the work item, acked by the
 * receiver, escalated if unacked. A `task` target must be this task or one of the
 * drawer's escalation subtasks; never a runtime, never Slack.
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return jsonErr("task id must be a uuid", 400);
  const body = await readJson<{
    target_type?: string;
    target?: string;
    body?: string;
    urgency?: string;
  }>(request);
  const targetType = body?.target_type;
  const target = (body?.target ?? "").trim();
  const text = (body?.body ?? "").trim();
  const urgency = body?.urgency === "urgent" ? "urgent" : "normal";
  if (targetType !== "work_item" && targetType !== "task") {
    return jsonErr("target_type must be work_item or task", 400);
  }
  if (!UUID_RE.test(target)) return jsonErr("target must be a uuid", 400);
  if (!text) return jsonErr("message body required", 400);
  if (text.length > 8000) return jsonErr("message too long (8000 max)", 400);
  try {
    // Scope the target to this task's own work-item set (the drawer's list).
    const { data: rows, error: rowsErr } = await auth.sb.rpc("task_work_items", {
      p_task_id: id,
    });
    if (rowsErr) throw new Error(rowsErr.message);
    const items = (Array.isArray(rows) ? rows : []) as Array<{ id: string; task_id?: string }>;
    const allowed =
      targetType === "work_item"
        ? items.some((w) => w.id === target)
        : target === id || items.some((w) => w.task_id === target);
    if (!allowed) return jsonErr("target is not on this task", 400);
    const { data, error } = await auth.sb.rpc("cockpit_message_send", {
      p_target_type: targetType,
      p_target: target,
      p_body: text,
      p_urgency: urgency,
    });
    if (error) throw new Error(error.message);
    return jsonOk({ ok: true, result: data });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
