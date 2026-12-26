"use client";

// The Goose sheet (T####### items 3-6, design §7.1, §7.3): header "Reading:
// <context>" with Expand and Minimize, the Active strip, one history filter,
// and either Main or a thread view (← Main, title, status pill).

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  cancelThread,
  contextKey,
  contextLabel,
  fetchThread,
  messageText,
  rowToUIMessage,
  spinOffThread,
  type GooseThreadDetail,
} from "@/lib/goose/client";
import type { GooseBarForm, GooseContextRef } from "@/lib/goose/contracts";
import { GooseMessage } from "./GooseMessage";
import { useGoose } from "./GooseProvider";
import { HistoryFilter } from "./HistoryFilter";
import { ThreadStrip, threadChipClass, threadChipState } from "./ThreadStrip";

export interface GooseSheetProps {
  form: GooseBarForm;
  context: GooseContextRef;
  expanded: boolean;
  /** Pixels free above the bar, below the record header. Null = not measured. */
  maxHeight: number | null;
  intro?: string;
  quickPrompts?: string[];
  /** Bump to refetch the open thread (after a reply). */
  threadTick: number;
  onQuickPrompt(text: string): void;
  onToggleExpand(): void;
  onMinimize(): void;
}

const OPEN_PX = 440;
const MIN_PX = 200;
const THREAD_POLL_MS = 5000;

const Typing = () => (
  <div className="goose-msg goose-msg-assistant">
    <span className="goose-msg-typing" role="status" aria-label="Goose is thinking">
      …
    </span>
  </div>
);

type ThreadState =
  | { id: string; detail: GooseThreadDetail; error: null }
  | { id: string; detail: null; error: string };

function ThreadView(props: { threadId: string; tick: number; pinBottom(): void }) {
  const { threadId, tick, pinBottom } = props;
  const goose = useGoose();
  const { openThread, refreshStatus } = goose;
  const [state, setState] = useState<ThreadState | null>(null);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);

  const current = state && state.id === threadId ? state : null;
  const status = current?.detail?.thread.status ?? null;

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetchThread(threadId)
        .then((detail) => {
          if (!cancelled) setState({ id: threadId, detail, error: null });
        })
        .catch((e: unknown) => {
          if (!cancelled) {
            // Keep what is on screen through a failed poll.
            setState((prev) =>
              prev && prev.id === threadId && prev.detail
                ? prev
                : { id: threadId, detail: null, error: e instanceof Error ? e.message : String(e) },
            );
          }
        });
    void load();
    const poll = status === "in_progress" ? setInterval(() => void load(), THREAD_POLL_MS) : null;
    return () => {
      cancelled = true;
      if (poll) clearInterval(poll);
    };
  }, [threadId, tick, reload, status]);

  const count = current?.detail?.messages.length ?? 0;
  useLayoutEffect(() => {
    pinBottom();
  }, [count, pinBottom]);

  const back = (
    <button type="button" className="goose-msg-link" onClick={() => openThread(null)}>
      ← Main
    </button>
  );

  if (!current) {
    return (
      <>
        <div className="goose-thread-head">{back}</div>
        <div className="goose-sheet-empty">Loading…</div>
      </>
    );
  }
  if (!current.detail) {
    return (
      <>
        <div className="goose-thread-head">{back}</div>
        <div className="goose-bar-error" role="alert">
          {current.error}
        </div>
      </>
    );
  }

  const { thread, messages } = current.detail;
  const reason = thread.status_reason ?? undefined;
  const chip = threadChipState({ status: thread.status, reason });
  const open = thread.status === "in_progress" || thread.status === "needs_input";

  async function cancel() {
    setBusy(true);
    try {
      await cancelThread(threadId);
    } catch {
      // The refetch below shows whether it took.
    } finally {
      setBusy(false);
      setReload((n) => n + 1);
      refreshStatus();
    }
  }

  return (
    <>
      <div className="goose-thread-head">
        {back}
        <span className="goose-thread-title">{thread.title || "Untitled thread"}</span>
        <span className={`goose-thread-pill ${threadChipClass(chip)}`}>{chip}</span>
        {open ? (
          <button
            type="button"
            className="goose-btn goose-btn-quiet"
            disabled={busy}
            onClick={() => void cancel()}
          >
            Cancel
          </button>
        ) : null}
      </div>
      {messages.length === 0 ? <div className="goose-sheet-empty">Nothing here yet.</div> : null}
      {messages.map((row) => (
        <GooseMessage key={row.id} message={rowToUIMessage(row)} onOpenThread={openThread} />
      ))}
      {thread.status === "in_progress" ? <Typing /> : null}
      {thread.status === "needs_input" ? (
        <div className="goose-thread-ask">Needs your input</div>
      ) : null}
      {thread.status === "failed" ? (
        <div className="goose-bar-error" role="alert">
          This thread failed{reason ? ` (${reason})` : ""}. Reply to try again.
        </div>
      ) : null}
    </>
  );
}

export function GooseSheet(props: GooseSheetProps) {
  const { context, expanded, maxHeight } = props;
  const goose = useGoose();
  const {
    loadStream,
    reloadStream,
    refreshStatus,
    openThread,
    openThreadId,
    messages,
    chatStatus,
    historyScope,
  } = goose;
  const [q, setQ] = useState("");
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const nearBottom = useRef(true);

  const key = contextKey(context);
  const label = contextLabel(context);
  const scope = context.kind === "record" ? historyScope : "all";
  const inThread = openThreadId !== null;

  // Main: (re)load whenever the filter, the record or the search changes.
  const contextRef = useRef(context);
  useEffect(() => {
    contextRef.current = context;
  }, [context]);
  useEffect(() => {
    if (inThread) return;
    void loadStream({ scope, context: contextRef.current, q: q || undefined });
  }, [inThread, scope, key, q, loadStream]);

  const pinBottom = useCallback(() => {
    const el = bodyRef.current;
    if (el && nearBottom.current) el.scrollTop = el.scrollHeight;
  }, []);

  const last = messages[messages.length - 1];
  const lastLen = last ? messageText(last).length + last.parts.length : 0;
  useLayoutEffect(() => {
    pinBottom();
  }, [messages.length, lastLen, chatStatus, inThread, pinBottom]);

  const spinOff = useCallback(
    async (messageId: string) => {
      const r = await spinOffThread({ source_message_id: messageId });
      refreshStatus();
      await reloadStream();
      openThread(r.thread_id);
    },
    [refreshStatus, reloadStream, openThread],
  );

  const room = maxHeight ?? OPEN_PX;
  const height = Math.max(MIN_PX, expanded ? room : Math.min(OPEN_PX, room));

  return (
    <section
      className={`goose-sheet${expanded ? " is-expanded" : ""}`}
      aria-label="Goose conversation"
      style={{ height }}
    >
      <div className="goose-sheet-head">
        <span className="goose-sheet-title">Goose</span>
        <span className="goose-sheet-reading" title={label}>
          Reading: {label}
        </span>
        <span className="goose-sheet-spacer" />
        {inThread ? null : (
          <HistoryFilter
            scope={scope}
            onScope={goose.setHistoryScope}
            query={q}
            onQuery={setQ}
            recordLabel={label}
            hideScope={context.kind !== "record"}
          />
        )}
        <button
          type="button"
          className="goose-sheet-btn"
          aria-pressed={expanded}
          onClick={props.onToggleExpand}
        >
          {expanded ? "Collapse" : "Expand"}
        </button>
        <button
          type="button"
          className="goose-sheet-btn goose-sheet-min"
          aria-label="Minimize"
          title="Minimize"
          onClick={props.onMinimize}
        >
          –
        </button>
      </div>

      <ThreadStrip summary={goose.summary} activeId={openThreadId} onOpen={openThread} />

      <div
        className="goose-sheet-body"
        ref={bodyRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {openThreadId !== null ? (
          <ThreadView threadId={openThreadId} tick={props.threadTick} pinBottom={pinBottom} />
        ) : (
          <>
            {goose.streamError ? (
              <div className="goose-bar-error" role="alert">
                {goose.streamError}
              </div>
            ) : null}
            {messages.length === 0 && chatStatus === "ready" ? (
              goose.streamLoading ? (
                <div className="goose-sheet-empty">Loading…</div>
              ) : (
                <>
                  <div className="goose-sheet-empty">
                    {q
                      ? "Nothing in your history matches."
                      : (props.intro ?? `Ask anything about ${label}.`)}
                  </div>
                  {!q && props.quickPrompts && props.quickPrompts.length > 0 ? (
                    <div className="goose-sheet-chips">
                      {props.quickPrompts.map((p) => (
                        <button
                          key={p}
                          type="button"
                          className="goose-chip-btn"
                          onClick={() => props.onQuickPrompt(p)}
                        >
                          {p}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </>
              )
            ) : null}
            {messages.map((m, i) => (
              <GooseMessage
                key={m.id}
                message={m}
                streaming={
                  i === messages.length - 1 && m.role === "assistant" && chatStatus === "streaming"
                }
                onSpinOff={spinOff}
                onOpenThread={openThread}
              />
            ))}
            {chatStatus === "submitted" ? <Typing /> : null}
            {goose.chatError ? (
              <div className="goose-bar-error" role="alert">
                {goose.chatError}
              </div>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
