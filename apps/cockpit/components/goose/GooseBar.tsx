"use client";

// The Goose bar: one component, two forms (T####### items 1, 3, 4; design
// §7.3).
//   page    pinned to the bottom of the page, centred, always showing the
//           composer (or docked, by personal setting).
//   drawer  opens DOCKED as two full-width buttons, Chat (with a badge) and
//           Talk, with no text input until asked. Chat expands to the
//           composer with the sheet open and the input focused; the sheet's
//           minimize returns to docked; Talk goes straight to live voice.
// Sheet states: open (about 440 px, upward) and expanded (up to just below
// the record header, found through `headerSelector`).

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  contextKey,
  contextLabel,
  messageText,
  newClientMsgId,
  replyToThread,
  type GooseAttachment,
} from "@/lib/goose/client";
import type {
  GooseBarMode,
  GooseBarProps,
  GooseContextRef,
  GooseSurface,
} from "@/lib/goose/contracts";
import { GooseComposer } from "./GooseComposer";
import { useGooseOptional } from "./GooseProvider";
import { GooseSheet } from "./GooseSheet";
import { GooseTalkView } from "./GooseTalk";
import { flagCount, useGooseFlag } from "./useGooseFlags";

const MIN_ROOM = 200;
const TASK_INTRO = "Opened from the board. Ask anything about this task, or try:";

function placeholderFor(form: "page" | "drawer", context: GooseContextRef): string {
  if (context.kind === "record") {
    if (context.table === "tasks") return "Ask about this task…";
    if (context.table === "approvals") return "Ask about this approval…";
    return "Ask Goose about this record…";
  }
  if (context.route.startsWith("/approvals")) return "Ask about your approvals…";
  if (context.route.startsWith("/tasks")) return "Ask about your tasks…";
  return form === "drawer" ? "Ask Goose about this record…" : "Ask Goose about this page…";
}

export function GooseBar(props: GooseBarProps) {
  const { form, context, initialMode, inert, headerSelector } = props;
  const goose = useGooseOptional();
  const enabled = Boolean(goose?.enabled);
  const key = contextKey(context);
  const label = contextLabel(context);
  const recordTable = context.kind === "record" ? context.table : null;
  const recordId = context.kind === "record" ? context.id : null;
  const isTask = recordTable === "tasks";
  const surface: GooseSurface = form;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const [room, setRoom] = useState<number | null>(null);
  const [focusReq, setFocusReq] = useState(0);
  const [threadTick, setThreadTick] = useState(0);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [replying, setReplying] = useState(false);
  const [viaInitial, setViaInitial] = useState<string | null>(null);

  const flag = useGooseFlag(recordTable, recordId, enabled && form === "drawer");

  const stored: GooseBarMode = goose ? goose.modeFor(form, context) : "docked";
  // The drawer has no bare-composer state; an inert bar never shows a sheet
  // or holds a call (rendering only: the stored state is left alone).
  let mode: GooseBarMode = form === "drawer" && stored === "composer" ? "open" : stored;
  if (inert && (mode === "open" || mode === "expanded" || mode === "talk")) {
    mode = form === "page" ? "composer" : "docked";
  }
  const sheetShowing = mode === "open" || mode === "expanded";
  const voiceEnabled = goose?.settings?.user?.live_voice_enabled !== false;
  const setModeRaw = goose?.setMode;
  const focusTick = goose?.focusTick ?? 0;

  // The latest context object, for callbacks that must not change identity
  // each time a parent re-creates it.
  const contextRef = useRef(context);
  useEffect(() => {
    contextRef.current = context;
  }, [context]);

  const setMode = useCallback(
    (m: GooseBarMode) => setModeRaw?.(form, contextRef.current, m),
    [setModeRaw, form],
  );
  const requestFocus = useCallback(() => setFocusReq((n) => n + 1), []);
  const clearFocus = useCallback(() => setFocusReq(0), []);

  // `initialMode` (a board card's Chat / Talk icon) is consumed once per record.
  const consumed = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled || !initialMode || inert || consumed.current === key) return;
    consumed.current = key;
    const frame = requestAnimationFrame(() => {
      setViaInitial(key);
      if (initialMode === "talk" && voiceEnabled) {
        setMode("talk");
      } else {
        setMode("open");
        requestFocus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [enabled, initialMode, inert, key, voiceEnabled, setMode, requestFocus]);

  // Cmd/Ctrl+J: the bar that is not inert takes it.
  const seenTick = useRef(focusTick);
  useEffect(() => {
    if (focusTick === seenTick.current) return;
    seenTick.current = focusTick;
    if (!enabled || inert) return;
    const frame = requestAnimationFrame(() => {
      if (mode === "docked" || mode === "talk") setMode("open");
      requestFocus();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusTick, enabled, inert, mode, setMode, requestFocus]);

  // Room for the sheet: from the bottom of the record header (the top bar on
  // a page) down to the top of the bar, so the header stays in view.
  const measure = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    const host = form === "drawer" ? root.closest("aside") : null;
    const sel = headerSelector ?? (form === "drawer" ? "[data-goose-header]" : "header.mobile-bar");
    let header: Element | null = null;
    try {
      header = (host ?? document).querySelector(sel);
    } catch {
      header = null; // a bad selector must not break the bar
    }
    const rect = header?.getBoundingClientRect();
    const top = rect && rect.height > 0 ? rect.bottom : host ? host.getBoundingClientRect().top : 0;
    const next = Math.max(MIN_ROOM, Math.floor(root.getBoundingClientRect().top - Math.max(0, top) - 8));
    setRoom((prev) => (prev === next ? prev : next));
  }, [form, headerSelector]);

  useLayoutEffect(() => {
    if (!enabled || !sheetShowing) return;
    const root = rootRef.current;
    const host = form === "drawer" ? (root?.closest("aside") ?? null) : null;
    // Expanded keeps the record header in view: a header that lives inside
    // the scroller (a task) is scrolled back to the top first.
    if (mode === "expanded") host?.querySelector(".drawer-body")?.scrollTo({ top: 0 });
    const frame = requestAnimationFrame(measure);
    window.addEventListener("resize", measure);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && root) {
      observer = new ResizeObserver(measure);
      observer.observe(root);
      if (host) observer.observe(host);
    }
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [enabled, sheetShowing, mode, form, key, measure]);

  if (!goose || !goose.enabled) return null;

  const restMode: GooseBarMode =
    form === "drawer"
      ? "docked"
      : goose.settings?.user?.page_bar_default === "docked"
        ? "docked"
        : "composer";
  const minimize = () => setMode(restMode);
  const openChat = () => {
    setMode("open");
    requestFocus();
  };

  const threadId = sheetShowing ? goose.openThreadId : null;
  const busy =
    replying || goose.chatStatus === "submitted" || goose.chatStatus === "streaming";

  function onSend(a: {
    text: string;
    attachments: GooseAttachment[];
    extra_context: GooseContextRef[];
    client_msg_id: string;
  }) {
    setReplyError(null);
    if (threadId) {
      setReplying(true);
      replyToThread(threadId, {
        client_msg_id: a.client_msg_id,
        content: a.text,
        context,
        source: surface,
      })
        .then(() => {
          setThreadTick((n) => n + 1);
          goose?.refreshStatus();
        })
        .catch((e: unknown) => setReplyError(e instanceof Error ? e.message : String(e)))
        .finally(() => setReplying(false));
      return;
    }
    goose?.send({
      text: a.text,
      context,
      surface,
      attachments: a.attachments,
      extra_context: a.extra_context,
      client_msg_id: a.client_msg_id,
    });
    if (!sheetShowing) setMode("open");
  }

  const badge =
    form === "drawer"
      ? flagCount(flag)
      : (goose.summary?.needs_input.length ?? 0) + (goose.summary?.proposals_open ?? 0);
  const quickPrompts =
    props.quickPrompts ?? goose.settings?.org?.quick_prompts?.[isTask ? "task" : form] ?? [];
  const intro = isTask && viaInitial === key ? TASK_INTRO : undefined;

  let lastAnswer = "";
  if (mode === "composer") {
    for (let i = goose.messages.length - 1; i >= 0; i -= 1) {
      if (goose.messages[i].role === "assistant") {
        lastAnswer = messageText(goose.messages[i]).replace(/\s+/g, " ").trim();
        break;
      }
    }
  }

  const composer = (
    <div className="goose-bar-row">
      <GooseComposer
        context={context}
        draftKey={threadId ? `thread:${threadId}` : key}
        placeholder={threadId ? "Reply in this thread…" : placeholderFor(form, context)}
        busy={busy}
        focusTick={focusReq}
        onFocusDone={clearFocus}
        voiceEnabled={voiceEnabled}
        allowAttach={!threadId}
        onSend={onSend}
        onStop={threadId ? undefined : goose.stop}
        onTalk={threadId ? undefined : () => setMode("talk")}
      />
      {form === "page" ? (
        <kbd className="goose-bar-kbd" title="Cmd or Ctrl + J focuses Goose" aria-hidden="true">
          ⌘J
        </kbd>
      ) : null}
    </div>
  );

  return (
    <div
      ref={rootRef}
      className={`goose-bar goose-bar-${form} is-${mode}${inert ? " is-inert" : ""}`}
      data-goose-bar={form}
      inert={inert || undefined}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        if (mode === "expanded") {
          e.stopPropagation();
          setMode("open");
        } else if (mode === "open") {
          e.stopPropagation();
          minimize();
        }
      }}
    >
      {sheetShowing ? (
        <GooseSheet
          form={form}
          context={context}
          expanded={mode === "expanded"}
          maxHeight={room}
          intro={intro}
          quickPrompts={quickPrompts}
          threadTick={threadTick}
          onQuickPrompt={(text) =>
            onSend({ text, attachments: [], extra_context: [], client_msg_id: newClientMsgId() })
          }
          onToggleExpand={() => setMode(mode === "expanded" ? "open" : "expanded")}
          onMinimize={minimize}
        />
      ) : null}

      {replyError && sheetShowing ? (
        <div className="goose-bar-error" role="alert">
          {replyError}
        </div>
      ) : null}

      {mode === "docked" ? (
        <div className="goose-bar-docked" role="toolbar" aria-label="Goose">
          <button type="button" className="goose-bar-chat" onClick={openChat}>
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path d="M4 5h16v11H9l-5 4z" />
            </svg>
            Chat
            {badge > 0 ? (
              <span className="goose-bar-badge" aria-label={`${badge} waiting on you`}>
                {badge}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            className="goose-bar-talk"
            disabled={!voiceEnabled}
            title={voiceEnabled ? `Talk about ${label}` : "Live voice is off in your Goose settings"}
            onClick={() => setMode("talk")}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
            </svg>
            Talk
          </button>
        </div>
      ) : mode === "talk" ? (
        <GooseTalkView
          context={context}
          surface={form}
          onEnd={minimize}
          actions={
            <button type="button" className="goose-btn" onClick={openChat}>
              Type instead
            </button>
          }
        />
      ) : (
        <>
          {mode === "composer" && lastAnswer ? (
            <button
              type="button"
              className="goose-bar-hint"
              aria-label="Open the Goose conversation"
              onClick={() => setMode("open")}
            >
              <span className="goose-bar-hint-name">Goose</span>
              <span className="goose-bar-hint-text">{lastAnswer.slice(0, 160)}</span>
              <span aria-hidden="true">⌃</span>
            </button>
          ) : null}
          {composer}
        </>
      )}
    </div>
  );
}
