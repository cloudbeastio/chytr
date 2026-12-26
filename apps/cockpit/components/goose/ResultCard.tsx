"use client";

// "Thread done · <title>" card in Main (T#######, design §7.1).

import type { GooseThreadRef } from "@/lib/goose/contracts";

const LABEL: Record<GooseThreadRef["status"], string> = {
  completed: "Thread done",
  failed: "Thread failed",
  cancelled: "Thread cancelled",
  needs_input: "Needs your input",
  in_progress: "Thread running",
};

export function ResultCard(props: {
  thread: GooseThreadRef | null;
  summary: string;
  onOpenThread(threadId: string): void;
}) {
  const { thread, summary } = props;
  return (
    <div className="goose-card goose-card-result">
      <div className="goose-card-kicker">
        {thread ? LABEL[thread.status] : "Thread done"}
        {thread?.title ? ` · ${thread.title}` : ""}
      </div>
      {summary ? <div className="goose-card-body">{summary}</div> : null}
      {thread ? (
        <div className="goose-card-actions">
          <button
            type="button"
            className="goose-btn"
            onClick={() => props.onOpenThread(thread.thread_id)}
          >
            Open thread
          </button>
        </div>
      ) : null}
    </div>
  );
}
