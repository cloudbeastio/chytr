/**
 * T#######: open the task drawer scrolled to a section (today: "work-items").
 *
 * Approval cards that reference a task (task_close_ack, a review / CoS needs_joe
 * question) link straight to the drawer's Work items section. The drawer stack is
 * keyed on (table, id) only, so the requested section rides a one-shot,
 * module-level hand-off that the section consumes on mount. A pasted link can ask
 * for the same thing with the `#work-items` hash.
 */
export type TaskSection = "work-items";

export const WORK_ITEMS_HASH = "#work-items";

let pending: { taskId: string; section: TaskSection } | null = null;

export function requestTaskSection(taskId: string, section: TaskSection): void {
  pending = { taskId, section };
}

/** True once per request for this task + section; the request is cleared. */
export function consumeTaskSection(taskId: string, section: TaskSection): boolean {
  if (pending && pending.taskId === taskId && pending.section === section) {
    pending = null;
    return true;
  }
  if (section === "work-items" && typeof window !== "undefined") {
    return window.location.hash === WORK_ITEMS_HASH;
  }
  return false;
}

type ApprovalLike = {
  item_type?: string | null;
  metadata?: Record<string, unknown> | null;
};

/**
 * Approval cards whose decision is about a task's agents: the close ack, and the
 * "needs your call" questions minted by a review check-in or a CoS escalation
 * check-in (item_type cockpit_question with metadata.checkin_review /
 * metadata.checkin_escalation).
 */
export function approvalLinksWorkItems(a: ApprovalLike | null | undefined): boolean {
  if (!a) return false;
  if (a.item_type === "task_close_ack") return true;
  if (a.item_type === "cockpit_question") {
    const m = a.metadata ?? {};
    return Boolean(m.checkin_review || m.checkin_escalation);
  }
  return false;
}

export function openTaskWorkItems(
  drawer: { openEntity: (table: string, id: string) => void } | null | undefined,
  taskId: string,
): void {
  requestTaskSection(taskId, "work-items");
  drawer?.openEntity("tasks", taskId);
}

function uuidOrNull(v: unknown): string | null {
  return typeof v === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
    ? v
    : null;
}

/** The task whose Work items section a card should open, or null for any other card. */
export function approvalWorkItemsTaskId(
  a: (ApprovalLike & { on_approve?: Record<string, unknown> | null }) | null | undefined,
): string | null {
  if (!approvalLinksWorkItems(a)) return null;
  const m = (a?.metadata ?? {}) as Record<string, unknown>;
  const review = (m.checkin_review ?? null) as Record<string, unknown> | null;
  const esc = (m.checkin_escalation ?? null) as Record<string, unknown> | null;
  if (review) return uuidOrNull(review.task_id);
  if (esc) return uuidOrNull(esc.parent_task_id) ?? uuidOrNull(esc.escalation_task_id);
  for (const raw of [m.task_ids, a?.on_approve?.task_ids]) {
    if (Array.isArray(raw)) {
      for (const v of raw) {
        const id = uuidOrNull(v);
        if (id) return id;
      }
    }
  }
  return uuidOrNull(m.task_id);
}
