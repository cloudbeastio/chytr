"use client";

/**
 * Swipe deck — end-of-deck knowledge-graph chat panel (P4, wave 3). "Keep
 * scrolling to talk to the knowledge graph" — see design doc §6.1/§6.2. Mirrors
 * `CardChat.tsx`'s message-list + input pattern but talks to the graph-wide
 * `/cockpit/api/deck/graph-chat` route (agentic tool-use over `lib/graphChat.ts`)
 * instead of one card's pre-fetched bundle, and leads with `CommandLauncher`
 * when the thread is empty.
 *
 * Strictly read-only, same discipline as `CardChat`: the route can only read +
 * answer. Every question is logged as a `chat_question` deck_event (design doc
 * §5 "pre-verdict questions are data-gap signals"); every launcher tap is logged
 * as `launcher_tap` (feeds the same learning loop that will eventually rank the
 * launcher's chip order — see `CommandLauncher.tsx`).
 */

import { useEffect, useRef, useState } from "react";
import { apiSend } from "@/lib/api/client";
import { logDeckEvent } from "@/lib/deckEvents";
import CommandLauncher, { type DeckCommand } from "@/components/CommandLauncher";

type ChatRole = "user" | "assistant" | "error";
type ChatMessage = {
  id: string;
  role: ChatRole;
  content: string;
  /** Tool names used to ground this answer (assistant messages only). */
  tools_used?: string[];
};

type ChatResponse =
  | { ok: true; answer: string; tools_used: string[] }
  | { ok: false; error: string };

const MAX_QUESTION_LEN = 2000;
const MAX_HISTORY_TURNS = 10;

function randomId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `local-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/** Humanize a tool slug for the "tools used" chips, e.g. `entity_timeline` →
 * "entity timeline". */
function humanizeTool(tool: string): string {
  return tool.replace(/_/g, " ");
}

export default function DeckChat() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, pending]);

  async function send(question: string) {
    const trimmed = question.trim();
    if (!trimmed || pending) return;
    if (trimmed.length > MAX_QUESTION_LEN) {
      setMessages((prev) => [
        ...prev,
        { id: randomId(), role: "error", content: `Question too long (max ${MAX_QUESTION_LEN} chars).` },
      ]);
      return;
    }

    const userMsg: ChatMessage = { id: randomId(), role: "user", content: trimmed };
    const history = messages
      .filter((m) => m.role === "user" || m.role === "assistant")
      .slice(-MAX_HISTORY_TURNS)
      .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

    setMessages((prev) => [...prev, userMsg]);
    setInput("");
    setPending(true);

    logDeckEvent({ event_type: "chat_question", text: trimmed });

    try {
      const res = await apiSend<ChatResponse>("/cockpit/api/deck/graph-chat", "POST", {
        question: trimmed,
        history,
      });
      if (res.ok) {
        setMessages((prev) => [
          ...prev,
          { id: randomId(), role: "assistant", content: res.answer, tools_used: res.tools_used },
        ]);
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

  function onPickCommand(command: DeckCommand) {
    logDeckEvent({ event_type: "launcher_tap", launcher_slug: command.slug });
    void send(command.seed_prompt);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send(input);
    }
  }

  return (
    <div className="deck-chat">
      <style>{DECK_CHAT_STYLE}</style>

      {messages.length === 0 ? <CommandLauncher onPick={onPickCommand} disabled={pending} /> : null}

      {messages.length ? (
        <div className="deck-chat-list" ref={listRef}>
          {messages.map((m) => (
            <div key={m.id} className={`deck-chat-msg deck-chat-msg-${m.role}`}>
              {m.role === "error" ? (
                <div className="error" style={{ marginBottom: 0 }}>
                  {m.content}
                </div>
              ) : (
                <>
                  <span className="deck-chat-msg-label">{m.role === "user" ? "You" : "Answer"}</span>
                  <p className="task-desc" style={{ margin: 0, whiteSpace: "pre-wrap" }}>
                    {m.content}
                  </p>
                  {m.tools_used && m.tools_used.length ? (
                    <div className="deck-chat-tools" aria-label="Tools used for this answer">
                      {m.tools_used.map((t, i) => (
                        <span key={`${t}-${i}`} className="deck-chat-tool-chip">
                          {humanizeTool(t)}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </>
              )}
            </div>
          ))}
          {pending ? (
            <div className="deck-chat-msg deck-chat-msg-assistant deck-chat-pending">
              <span className="deck-chat-msg-label">Answer</span>
              <p className="task-desc" style={{ margin: 0 }}>
                Thinking &amp; looking things up…
              </p>
            </div>
          ) : null}
        </div>
      ) : (
        <p className="task-desc" style={{ marginTop: 0 }}>
          Ask about any entity, deal, or meeting in the graph. Read-only: I can look
          things up and explain — deciding, sending, or promoting still happens on the
          deck or by you directly.
        </p>
      )}

      <div className="deck-chat-input">
        <textarea
          rows={2}
          placeholder="Ask the graph anything…"
          value={input}
          maxLength={MAX_QUESTION_LEN}
          disabled={pending}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          aria-label="Ask the knowledge graph"
        />
        <button type="button" className="btn" disabled={pending || !input.trim()} onClick={() => void send(input)}>
          {pending ? "Asking…" : "Ask"}
        </button>
      </div>
    </div>
  );
}

const DECK_CHAT_STYLE = `
.deck-chat {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
.deck-chat-list {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  max-height: 26rem;
  overflow-y: auto;
  padding-right: 0.15rem;
}
.deck-chat-msg {
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 0.5rem 0.65rem;
  background: var(--bg2);
}
.deck-chat-msg-user {
  background: transparent;
  border-style: dashed;
}
.deck-chat-msg-label {
  display: block;
  font-size: 0.62rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  opacity: 0.6;
  margin-bottom: 0.2rem;
}
.deck-chat-pending .task-desc {
  opacity: 0.7;
  font-style: italic;
}
.deck-chat-tools {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
  margin-top: 0.4rem;
}
.deck-chat-tool-chip {
  font-size: 0.62rem;
  letter-spacing: 0.03em;
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 0.1rem 0.5rem;
  opacity: 0.7;
}
.deck-chat-input {
  display: flex;
  gap: 0.5rem;
  align-items: flex-end;
}
.deck-chat-input textarea {
  flex: 1;
  margin-bottom: 0;
  resize: vertical;
}
`;
