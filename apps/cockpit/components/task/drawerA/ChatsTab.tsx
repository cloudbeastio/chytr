"use client";

import { useEffect, useState } from "react";
import { Icon } from "@/components/task/drawerA/icons";
import { fetchThread, newClientMsgId, replyToThread, type GooseThreadDetail } from "@/lib/goose/client";
import { isMainChatId, type MainChatTurn } from "@/lib/goose/mainChat";
import { ptStamp, ptTime, threadStatusLabel, type TlThread } from "@/lib/task/drawerTimeline";

type Props = {
  taskId: string;
  taskTitle: string;
  threads: TlThread[];
  /** T#######: the viewer's Main-thread turns tagged to this task. */
  mainChat?: { id: string; messages: MainChatTurn[] } | null;
  loading: boolean;
  error: string | null;
  /** Thread to show; null = the list. */
  threadId: string | null;
  onSelectThread: (id: string | null) => void;
  onBackToActivity: () => void;
  /** Opens the Goose bar on this task to start a new chat; absent when Goose is off. */
  onNewChat?: () => void;
  onReplied: () => void;
};

/**
 * Chats — the viewer's private Goose chats on this task: threads linked to it
 * (`goose_record_threads`, user_id = auth.uid()) plus one "Main chat on this
 * task" entry for questions asked from this task's Goose bar, which land on
 * the viewer's Main thread (T#######). The Main entry shows only the turns
 * tagged to this task and continues in the Goose bar, never through
 * replyToThread. Never work-item messages: those live in the Messages tab.
 */
export function ChatsTab({
  taskId,
  taskTitle,
  threads,
  mainChat,
  loading,
  error,
  threadId,
  onSelectThread,
  onBackToActivity,
  onNewChat,
  onReplied,
}: Props) {
  // Keyed by thread id so a stale load never shows under another thread.
  const [loaded, setLoaded] = useState<{ id: string; detail?: GooseThreadDetail; error?: string } | null>(null);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const detail = loaded && loaded.id === threadId ? (loaded.detail ?? null) : null;
  const detailError =
    replyError ?? (loaded && loaded.id === threadId ? (loaded.error ?? null) : null);

  const mainSelected = isMainChatId(threadId);

  useEffect(() => {
    if (!threadId || isMainChatId(threadId)) return;
    let cancelled = false;
    fetchThread(threadId)
      .then((d) => {
        if (!cancelled) setLoaded({ id: threadId, detail: d });
      })
      .catch((e: unknown) => {
        if (!cancelled) setLoaded({ id: threadId, error: e instanceof Error ? e.message : String(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [threadId]);

  async function sendReply() {
    if (!threadId || !draft.trim()) return;
    setSending(true);
    setReplyError(null);
    try {
      await replyToThread(threadId, {
        client_msg_id: newClientMsgId(),
        content: draft.trim(),
        context: { kind: "record", table: "tasks", id: taskId, label: taskTitle },
        source: "drawer",
      });
      setDraft("");
      setLoaded({ id: threadId, detail: await fetchThread(threadId) });
      onReplied();
    } catch (e) {
      setReplyError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  }

  if (threadId && mainSelected) {
    const turns = mainChat && mainChat.id === threadId ? mainChat.messages : [];
    const first = turns[0]?.created_at;
    return (
      <div className="tda-pane" data-testid="tda-chat-main">
        <div className="tda-apart tda-return">
          <button type="button" className="tda-link" onClick={() => onSelectThread(null)}>
            <Icon name="back" /> All chats
          </button>
          <button type="button" className="tda-link" onClick={onBackToActivity}>
            Back to activity
          </button>
        </div>
        <h2>Main chat on this task</h2>
        <div className="tda-meta">
          Goose · {first ? `${ptStamp(first)} PT · ` : ""}
          {turns.length} message{turns.length === 1 ? "" : "s"} asked on this task
        </div>
        {loading && turns.length === 0 ? <p className="tda-hint">Loading chat…</p> : null}
        {!loading && turns.length === 0 ? (
          <p className="tda-hint">No Goose messages on this task yet.</p>
        ) : null}
        <div className="tda-thread">
          {turns.map((m) => (
            <div className="tda-turn" key={m.id}>
              <div className="tda-line">
                <b>{m.role === "user" ? "You" : "Goose"}</b>
                <time dateTime={m.created_at}>{ptTime(m.created_at)}</time>
              </div>
              {m.content}
            </div>
          ))}
        </div>
        <div className="tda-apart">
          <span className="tda-meta">Private · only you see this chat</span>
          {onNewChat ? (
            <button type="button" className="tda-btn" onClick={onNewChat}>
              <Icon name="chat" size={14} /> Continue
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  if (threadId) {
    const summary = threads.find((t) => t.id === threadId);
    const turns = (detail?.messages ?? []).filter(
      (m) => (m.kind === "text" || m.kind === "voice") && m.content.trim(),
    );
    return (
      <div className="tda-pane" data-testid="tda-chat-thread">
        <div className="tda-apart tda-return">
          <button type="button" className="tda-link" onClick={() => onSelectThread(null)}>
            <Icon name="back" /> All chats
          </button>
          <button type="button" className="tda-link" onClick={onBackToActivity}>
            Back to activity
          </button>
        </div>
        <h2>{detail?.thread.title || summary?.title || "Goose chat"}</h2>
        <div className="tda-meta">
          Goose · {ptStamp(summary?.created_at)} PT ·{" "}
          {threadStatusLabel(detail?.thread.status ?? summary?.status ?? "")}
        </div>
        {detailError ? <p className="tda-error">{detailError}</p> : null}
        {!detail && !detailError ? <p className="tda-hint">Loading thread…</p> : null}
        <div className="tda-thread">
          {turns.map((m) => (
            <div className="tda-turn" key={m.id}>
              <div className="tda-line">
                <b>{m.role === "user" ? "You" : "Goose"}</b>
                <time dateTime={m.created_at}>{ptTime(m.created_at)}</time>
              </div>
              {m.content}
            </div>
          ))}
        </div>
        <div className="tda-draft">
          <textarea
            aria-label="Reply to Goose"
            placeholder="Reply to Goose…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="tda-apart">
            <span className="tda-meta">Private · only you see this thread</span>
            <button
              type="button"
              className="tda-btn"
              disabled={sending || !draft.trim()}
              onClick={() => void sendReply()}
            >
              {sending ? "Sending…" : "Reply"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="tda-pane" data-testid="tda-chats">
      <div className="tda-apart">
        <h2>Goose chats</h2>
        <span className="tda-meta tda-line">
          <Icon name="lock" size={13} />
          Only you
        </span>
      </div>
      {error ? <p className="tda-error">{error}</p> : null}
      {loading && threads.length === 0 ? <p className="tda-hint">Loading chats…</p> : null}
      {threads.map((t) => (
        <button type="button" className="tda-resource" key={t.id} onClick={() => onSelectThread(t.id)}>
          <span className="tda-node">
            <Icon name="chat" />
          </span>
          <span>
            <span className="tda-apart">
              <b>{t.title || "Goose chat"}</b>
              <time dateTime={t.last_activity_at}>{ptTime(t.last_activity_at)}</time>
            </span>
            <small>
              {ptStamp(t.last_activity_at)} ·{" "}
              <span className={t.status === "needs_input" ? "tda-blue" : undefined}>
                {threadStatusLabel(t.status)}
              </span>
            </small>
          </span>
          <Icon name="right" size={15} />
        </button>
      ))}
      {!loading && threads.length === 0 && !error ? (
        <p className="tda-hint">
          No Goose chats on this task yet. Ask Goose from the bar on this task and the chat lands
          here.
        </p>
      ) : null}
      {onNewChat ? (
        <div className="tda-row-actions">
          <button type="button" className="tda-btn" onClick={onNewChat}>
            <Icon name="chat" size={14} /> New chat with Goose
          </button>
        </div>
      ) : null}
      <div className="tda-hint">
        Only your own Goose chats appear here: questions you asked on this task and threads
        linked to it.
      </div>
    </div>
  );
}
