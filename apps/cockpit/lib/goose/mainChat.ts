// Goose questions asked "on the record" (T#######).
//
// A question typed in a record's Goose bar is saved to the user's single Main
// thread (goose_threads.kind = 'main'), tagged with goose_messages.context_table
// / context_id = the record. goose_record_threads only returns spun-off threads
// (kind = 'thread'), so the task and desk drawers synthesize one "Main chat on
// this record" entry from those tagged Main-thread messages.
//
// Pure helpers, no imports: shared by the routes, the drawers and the tests.

export type MainChatTurn = {
  id: string;
  role: "user" | "assistant";
  content: string;
  created_at: string;
};

const PREFIX = "main:";

/** Synthetic chat id for the viewer's Main-thread messages on one record. */
export function mainChatId(table: string, id: string): string {
  return `${PREFIX}${table}:${id.toLowerCase()}`;
}

export function isMainChatId(id: string | null | undefined): boolean {
  return typeof id === "string" && id.startsWith(PREFIX);
}

export function parseMainChatId(id: string | null | undefined): { table: string; id: string } | null {
  if (!isMainChatId(id)) return null;
  const rest = String(id).slice(PREFIX.length);
  const i = rest.indexOf(":");
  if (i <= 0 || i === rest.length - 1) return null;
  return { table: rest.slice(0, i), id: rest.slice(i + 1) };
}

/** A stored message's readable text: content, else its text parts. */
export function rowText(row: Record<string, unknown>): string {
  const content = typeof row.content === "string" ? row.content.trim() : "";
  if (content) return content;
  let out = "";
  if (Array.isArray(row.parts)) {
    for (const p of row.parts) {
      if (p && typeof p === "object" && (p as { type?: unknown }).type === "text") {
        const t = (p as { text?: unknown }).text;
        if (typeof t === "string") out += t;
      }
    }
  }
  return out.trim();
}

/**
 * The readable Main-thread turns among raw goose_messages rows, oldest first.
 * Rows from any other thread are dropped: goose_history('record', …) returns
 * messages from EVERY thread on the record, and spun-off threads are listed
 * on their own — keeping them here would show them twice.
 */
export function mainChatTurns(rows: unknown[], mainThreadId: string | null): MainChatTurn[] {
  if (!mainThreadId) return [];
  const main = mainThreadId.toLowerCase();
  const out: MainChatTurn[] = [];
  const seen = new Set<string>();
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    if (String(r.thread_id ?? "").toLowerCase() !== main) continue;
    if (r.role !== "user" && r.role !== "assistant") continue;
    const kind = typeof r.kind === "string" ? r.kind : "text";
    if (kind !== "text" && kind !== "voice") continue;
    const id = String(r.id ?? "");
    if (!id || seen.has(id)) continue;
    const content = rowText(r);
    if (!content) continue;
    seen.add(id);
    out.push({ id, role: r.role === "user" ? "user" : "assistant", content, created_at: String(r.created_at ?? "") });
  }
  out.sort((a, b) =>
    a.created_at === b.created_at ? (a.id < b.id ? -1 : 1) : a.created_at < b.created_at ? -1 : 1,
  );
  return out;
}

export const MAIN_CHAT_STATUS = "main";
