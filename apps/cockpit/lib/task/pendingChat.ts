// T#######: open the task drawer straight on one Chats entry.
//
// The desk drawer's Chats tab lists "Main chat" entries for the desk's tasks;
// clicking one opens that task's drawer on its Chats entry. The entity drawer
// stack only carries (table, id, goose), so the desk leaves a one-shot intent
// here and TaskDrawerA reads it when it mounts for that task.

let pending: { taskId: string; chatId: string; at: number } | null = null;

/** Stale intents (the drawer never mounted) expire after this long. */
const TTL_MS = 10_000;

export function requestTaskChat(taskId: string, chatId: string): void {
  pending = { taskId: taskId.toLowerCase(), chatId, at: Date.now() };
}

/** The chat to open for this task, without consuming it (safe in render). */
export function peekTaskChat(taskId: string): string | null {
  if (!pending) return null;
  if (Date.now() - pending.at > TTL_MS) {
    pending = null;
    return null;
  }
  return pending.taskId === taskId.toLowerCase() ? pending.chatId : null;
}

export function clearTaskChat(taskId: string): void {
  if (pending && pending.taskId === taskId.toLowerCase()) pending = null;
}
