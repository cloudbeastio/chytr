"use client";

/**
 * Swipe deck — card-scoped Q&A chat panel (P2/wave 2). "Ask about this card" —
 * mounted as the final section of the detail stack (`components/SwipeDetail.tsx`).
 * See `(internal design doc)` §6.1
 * (grounded chat — this is the card-scoped subset) and §5 (`deck_events`
 * `chat_question`).
 *
 * Strictly read-only: the server route (`/cockpit/api/deck/chat`) can only
 * read + answer, never mutate. Every question sent is logged as a
 * `chat_question` `deck_events` row per the design doc's "pre-verdict
 * questions are data-gap signals" pattern — a recurring question here is a
 * card-composition fix, not a repeated question.
 */

import { useEffect, useRef, useState } from "react";
import { apiSend } from "@/lib/api/client";
import { logDeckEvent } from "@/lib/deckEvents";
import type { Approval } from "@/lib/types";

export type CardChatProps = {
  approval: Approval;
};

type ChatRole = "user" | "assistant" | "error";
type ChatMessage = {
  id: string;
  role: ChatRole;
  content: string;
};

type ChatResponse = { ok: true; answer: string } | { ok: false; error: string };

const MAX_QUESTION_LEN = 2000;
const MAX_HISTORY_TURNS = 10;

function randomId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `local-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export default function CardChat({ approval }: CardChatProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  // Reset the conversation when the card changes underneath this component
  // (the deck reuses one mounted detail stack across cards in some flows).
  useEffect(() => {
    setMessages([]);
    setInput("");
    setPending(false);
  }, [approval.id]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, pending]);

  async function send() {
    const question = input.trim();
    if (!question || pending) return;
    if (question.length > MAX_QUESTION_LEN) {
      setMessages((prev) => [
        ...prev,
        { id: randomId(), role: "error", content: `Question too long (max ${MAX_QUESTION_LEN} chars).` },
      ]);
      return;
    }

    const userMsg: ChatMessage = { id: randomId(), role: "user", content: question };
    const history = messages
      .filter((m) => m.role === "user" || m.role === "assistant")
      .slice(-MAX_HISTORY_TURNS)
      .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

    setMessages((prev) => [...prev, userMsg]);
    setInput("");
    setPending(true);

    logDeckEvent({
      event_type: "chat_question",
      approval_id: approval.id,
      item_type: approval.item_type,
      text: question,
    });

    try {
      const res = await apiSend<ChatResponse>("/cockpit/api/deck/chat", "POST", {
        approval_id: approval.id,
        question,
        history,
      });
      if (res.ok) {
        setMessages((prev) => [...prev, { id: randomId(), role: "assistant", content: res.answer }]);
      } else {
        setMessages((prev) => [...prev, { id: randomId(), role: "error", content: res.error }]);
      }
    } catch (e) {
      setMessages((prev) => [
        ...prev,
        { id: randomId(), role: "error", content: e instanceof Error ? e.message : String(e) },
      ]);
    } finally {
      setPending(false);
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  }

  return (
    <div className="card-chat">
      <style>{CARD_CHAT_STYLE}</style>

      {messages.length ? (
        <div className="card-chat-list" ref={listRef}>
          {messages.map((m) => (
            <div key={m.id} className={`card-chat-msg card-chat-msg-${m.role}`}>
              {m.role === "error" ? (
                <div className="error" style={{ marginBottom: 0 }}>
                  {m.content}
                </div>
              ) : (
                <>
                  <span className="card-chat-msg-label">{m.role === "user" ? "You" : "Answer"}</span>
                  <p className="task-desc" style={{ margin: 0, whiteSpace: "pre-wrap" }}>
                    {m.content}
                  </p>
                </>
              )}
            </div>
          ))}
          {pending ? (
            <div className="card-chat-msg card-chat-msg-assistant card-chat-pending">
              <span className="card-chat-msg-label">Answer</span>
              <p className="task-desc" style={{ margin: 0 }}>
                Thinking…
              </p>
            </div>
          ) : null}
        </div>
      ) : (
        <p className="task-desc" style={{ marginTop: 0 }}>
          Ask a question about this card — grounded in its own data, related entities, and
          recent activity. Read-only: I can explain, not act.
        </p>
      )}

      <div className="card-chat-input">
        <textarea
          rows={2}
          placeholder="Ask about this card…"
          value={input}
          maxLength={MAX_QUESTION_LEN}
          disabled={pending}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          aria-label="Ask about this card"
        />
        <button type="button" className="btn" disabled={pending || !input.trim()} onClick={() => void send()}>
          {pending ? "Asking…" : "Ask"}
        </button>
      </div>
    </div>
  );
}

const CARD_CHAT_STYLE = `
.card-chat {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
.card-chat-list {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  max-height: 16rem;
  overflow-y: auto;
  padding-right: 0.15rem;
}
.card-chat-msg {
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 0.5rem 0.65rem;
  background: var(--bg2);
}
.card-chat-msg-user {
  background: transparent;
  border-style: dashed;
}
.card-chat-msg-label {
  display: block;
  font-size: 0.62rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  opacity: 0.6;
  margin-bottom: 0.2rem;
}
.card-chat-pending .task-desc {
  opacity: 0.7;
  font-style: italic;
}
.card-chat-input {
  display: flex;
  gap: 0.5rem;
  align-items: flex-end;
}
.card-chat-input textarea {
  flex: 1;
  margin-bottom: 0;
  resize: vertical;
}
`;
