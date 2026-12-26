"use client";

// The "Active" strip at the top of the sheet (T#######, design §7.1, §7.11
// row 3): threads that are running or need input. Labels follow the mockup;
// the stored statuses are unchanged.

import type { GooseStatusSummary, GooseThreadRef } from "@/lib/goose/contracts";

export type ThreadChipState =
  | "needs input"
  | "running"
  | "waiting"
  | "done"
  | "failed"
  | "cancelled";

export function threadChipState(t: Pick<GooseThreadRef, "status" | "reason">): ThreadChipState {
  switch (t.status) {
    case "needs_input":
      return "needs input";
    case "in_progress":
      return typeof t.reason === "string" && t.reason.startsWith("held:") ? "waiting" : "running";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    default:
      return "cancelled";
  }
}

export const threadChipClass = (state: ThreadChipState) =>
  `goose-thread-chip-${state.replace(" ", "-")}`;

export function ThreadStrip(props: {
  summary: GooseStatusSummary | null;
  activeId: string | null;
  onOpen(threadId: string): void;
}) {
  const seen = new Set<string>();
  const threads: GooseThreadRef[] = [];
  for (const t of [...(props.summary?.needs_input ?? []), ...(props.summary?.in_progress ?? [])]) {
    if (seen.has(t.thread_id)) continue;
    seen.add(t.thread_id);
    threads.push(t);
  }
  if (threads.length === 0) return null;
  return (
    <div className="goose-sheet-strip" role="group" aria-label="Active threads">
      <span className="goose-sheet-label">Active</span>
      {threads.map((t) => {
        const state = threadChipState(t);
        const active = t.thread_id === props.activeId;
        return (
          <button
            key={t.thread_id}
            type="button"
            className={`goose-thread-chip ${threadChipClass(state)}${active ? " is-active" : ""}`}
            aria-pressed={active}
            onClick={() => props.onOpen(t.thread_id)}
          >
            {t.title || "Untitled"} · {state}
          </button>
        );
      })}
    </div>
  );
}
