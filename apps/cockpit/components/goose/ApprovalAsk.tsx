"use client";

// Inline Ask panel for one approval card (T####### item 21, design §7.7).
// Read-only: Goose explains, never decides. Nothing here calls an approvals
// route; the card's own Approve / Reject / Backlog row is the only way to
// act. Mount it under the card always: it renders nothing until `open` or
// `talking` is true.

import { useMemo, useState } from "react";
import { useChat } from "@ai-sdk/react";
import {
  GOOSE_MAX_TEXT,
  createGooseTransport,
  newClientMsgId,
  type GooseSendBody,
  type GooseUIMessage,
} from "@/lib/goose/client";
import type { ApprovalAskProps, GooseContextRef } from "@/lib/goose/contracts";
import { GooseMessage } from "./GooseMessage";
import { useGooseOptional } from "./GooseProvider";
import { GooseTalk } from "./GooseTalk";
import { IconGooseTalk } from "@/components/gooseIcons";

const DEFAULT_PROMPTS = [
  "What happens if I approve?",
  "What's the risk?",
  "What is it waiting on?",
  "Summarize the evidence",
];

export function ApprovalAsk(props: ApprovalAskProps) {
  const { approval, open, talking } = props;
  const goose = useGooseOptional();
  const reloadMain = goose?.reloadStream;
  const [text, setText] = useState("");

  const context = useMemo<GooseContextRef>(
    () => ({ kind: "record", table: "approvals", id: approval.id, label: approval.title }),
    [approval.id, approval.title],
  );
  const transport = useMemo(() => createGooseTransport(), []);
  const chat = useChat<GooseUIMessage>({
    id: `goose-approval-${approval.id}`,
    transport,
    // The turn is saved to Main, tagged to this approval.
    onFinish: () => void reloadMain?.(),
  });
  const { messages, status } = chat;
  const busy = status === "submitted" || status === "streaming";

  if (!goose || !goose.enabled || (!open && !talking)) return null;

  function ask(raw: string) {
    const q = raw.trim();
    if (!q || q.length > GOOSE_MAX_TEXT || busy) return;
    const body: GooseSendBody = {
      client_msg_id: newClientMsgId(),
      context,
      surface: "approval",
      approval_id: approval.id,
    };
    chat.clearError();
    void chat.sendMessage({ text: q }, { body });
    setText("");
  }

  const prompts = goose.settings?.org?.quick_prompts?.approval ?? DEFAULT_PROMPTS;

  return (
    <div className="goose-ask" data-approval-id={approval.id}>
      {talking ? (
        <GooseTalk
          context={context}
          surface="approval"
          approvalId={approval.id}
          onEnd={props.onTalkToggle}
        />
      ) : null}
      {open ? (
        <>
          <div className="goose-sheet-chips">
            {prompts.map((p) => (
              <button
                key={p}
                type="button"
                className="goose-chip-btn"
                disabled={busy}
                onClick={() => ask(p)}
              >
                {p}
              </button>
            ))}
          </div>
          {messages.length > 0 || busy ? (
            <div className="goose-ask-list" aria-live="polite">
              {messages.map((m, i) => (
                <GooseMessage
                  key={m.id}
                  message={m}
                  streaming={
                    i === messages.length - 1 && m.role === "assistant" && status === "streaming"
                  }
                  onOpenThread={goose.openThread}
                />
              ))}
              {status === "submitted" ? (
                <span className="goose-msg-typing" role="status" aria-label="Goose is thinking">
                  …
                </span>
              ) : null}
            </div>
          ) : null}
          {chat.error ? (
            <div className="goose-bar-error" role="alert">
              {chat.error.message || "Goose could not answer"}
            </div>
          ) : null}
          <form
            className="goose-ask-form"
            onSubmit={(e) => {
              e.preventDefault();
              ask(text);
            }}
          >
            <input
              className="goose-ask-input"
              aria-label="Ask Goose about this approval"
              placeholder="Ask about this approval…"
              maxLength={GOOSE_MAX_TEXT}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <button
              type="button"
              className={`goose-ask-icon${talking ? " is-on" : ""}`}
              aria-label="Talk to Goose about this approval"
              aria-pressed={talking}
              onClick={props.onTalkToggle}
            >
              <IconGooseTalk size={16} />
            </button>
            <button
              type="submit"
              className="goose-bar-send"
              aria-label="Send"
              disabled={busy || !text.trim()}
            >
              ↑
            </button>
          </form>
          {messages.length > 0 ? (
            <div className="goose-ask-foot">
              Saved to your Main stream, tagged to this approval ·{" "}
              <button
                type="button"
                className="goose-msg-link"
                onClick={() => {
                  goose.openThread(null);
                  goose.setMode("page", { kind: "route", route: "/approvals" }, "open");
                }}
              >
                Continue in Goose
              </button>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
