"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/task/drawerA/icons";
import { apiSend } from "@/lib/api/client";
import type { TaskMessage } from "@/lib/cbmain";
import { messageStateLabel } from "@/lib/messageState";
import type { TaskWorkItem } from "@/lib/workItems";
import { ptStamp, ptTime, roleLabel, workItemLabel } from "@/lib/task/drawerTimeline";

type Props = {
  taskId: string;
  messages: TaskMessage[];
  workItems: TaskWorkItem[];
  /** The open work item a new message goes to; null = the task itself. */
  target: TaskWorkItem | null;
  canMessage: boolean;
  composing: boolean;
  onComposingChange: (v: boolean) => void;
  highlightId: string | null;
  error: string | null;
  onSent: () => void;
  onOpenSession: (url: string) => void;
  onBackToActivity: () => void;
};

/**
 * Messages — the work-item delivery log (ops.work_item_messages via
 * task_messages_list). "Message agent" composes through message_send to the
 * current work item (POST /cockpit/api/tasks/:id/messages). Never Goose.
 */
export function MessagesTab({
  taskId,
  messages,
  workItems,
  target,
  canMessage,
  composing,
  onComposingChange,
  highlightId,
  error,
  onSent,
  onOpenSession,
  onBackToActivity,
}: Props) {
  const [body, setBody] = useState("");
  const [urgent, setUrgent] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sentNote, setSentNote] = useState<string | null>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const wiById = new Map(workItems.map((w) => [w.id, w]));

  useEffect(() => {
    if (composing) boxRef.current?.focus();
  }, [composing]);

  useEffect(() => {
    if (!highlightId) return;
    document
      .querySelector(`[data-message-id="${CSS.escape(highlightId)}"]`)
      ?.scrollIntoView({ block: "center" });
  }, [highlightId]);

  const targetLabel = target
    ? `${target.claimed_by_name ?? roleLabel(target.role, target.kind)} · ${roleLabel(target.role, target.kind)} · ${workItemLabel(target)}`
    : "This task (no open work item — the next session picks it up)";

  async function send() {
    const text = body.trim();
    if (!text) return;
    setSending(true);
    setSendError(null);
    setSentNote(null);
    try {
      await apiSend(`/cockpit/api/tasks/${encodeURIComponent(taskId)}/messages`, "POST", {
        target_type: target ? "work_item" : "task",
        target: target ? target.id : taskId,
        body: text,
        urgency: urgent ? "urgent" : "normal",
      });
      setBody("");
      setUrgent(false);
      setSentNote("Sent. Delivery state updates below.");
      onComposingChange(false);
      onSent();
    } catch (e) {
      setSendError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  }

  const newestFirst = [...messages].sort(
    (a, b) => (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0),
  );

  return (
    <div className="tda-pane" data-testid="tda-messages">
      <div className="tda-apart">
        <h2>Work-item messages</h2>
        {canMessage ? (
          <button
            type="button"
            className="tda-btn"
            aria-pressed={composing}
            onClick={() => onComposingChange(!composing)}
            data-testid="tda-message-agent"
          >
            <Icon name="send" size={14} /> Message agent
          </button>
        ) : null}
      </div>
      {composing && canMessage ? (
        <div className="tda-draft" data-testid="tda-message-composer">
          <div className="tda-meta">To {targetLabel}</div>
          <textarea
            ref={boxRef}
            aria-label="Message"
            placeholder="Instructions for the agent working this item…"
            value={body}
            maxLength={8000}
            onChange={(e) => setBody(e.target.value)}
          />
          <div className="tda-apart">
            <label className="tda-line tda-meta">
              <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} />
              Urgent
            </label>
            <span className="tda-line">
              <button type="button" className="tda-btn" onClick={() => onComposingChange(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="tda-btn"
                disabled={sending || !body.trim()}
                onClick={() => void send()}
              >
                {sending ? "Sending…" : "Send"}
              </button>
            </span>
          </div>
        </div>
      ) : null}
      {sendError ? <p className="tda-error">{sendError}</p> : null}
      {sentNote ? <p className="tda-hint">{sentNote}</p> : null}
      {error ? <p className="tda-error">{error}</p> : null}
      {newestFirst.length === 0 && !error ? (
        <p className="tda-hint">No work-item messages on this task yet.</p>
      ) : null}
      {newestFirst.map((m) => {
        const w = m.work_item_id ? wiById.get(m.work_item_id) : undefined;
        const from = m.from_name ?? m.from_label ?? "the operator";
        const to = w?.claimed_by_name ?? (w ? roleLabel(w.role, w.kind) : "task");
        return (
          <div
            className={`tda-message${highlightId === m.id ? " tda-highlight" : ""}`}
            key={m.id}
            data-message-id={m.id}
          >
            <div className="tda-apart">
              <b>
                {from} → {to}
              </b>
              <time dateTime={m.created_at} title={ptStamp(m.created_at)}>
                {ptStamp(m.created_at)}
              </time>
            </div>
            <p>{m.body}</p>
            <div className="tda-apart">
              <small>
                {m.work_item_short_id ?? (w ? workItemLabel(w) : "Task")} ·{" "}
                {messageStateLabel({ ...m, channel: null })}
                {m.urgency === "urgent" ? " · Urgent" : ""}
                {m.acked_at ? ` · acked ${ptTime(m.acked_at)}` : ""}
              </small>
              {w?.session_url ? (
                <button type="button" className="tda-link" onClick={() => onOpenSession(w.session_url!)}>
                  {roleLabel(w.role, w.kind)} session <Icon name="arrow" size={13} />
                </button>
              ) : null}
            </div>
            {m.last_error ? <small>{m.last_error}</small> : null}
          </div>
        );
      })}
      <div className="tda-row-actions">
        <button type="button" className="tda-link" onClick={onBackToActivity}>
          <Icon name="back" /> Back to activity
        </button>
      </div>
    </div>
  );
}
