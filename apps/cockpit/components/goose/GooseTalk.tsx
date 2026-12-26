"use client";

// Live voice for a record, an approval, a task or a page (T####### item 2;
// T####### shared tools with text chat). Deck verdict tools stay on SwipeDeck only.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApiRequestError } from "@/lib/api/client";
import { contextKey, contextLabel, newClientMsgId, voiceBrief, voiceTool, voiceTurn } from "@/lib/goose/client";
import type { GooseTalkProps } from "@/lib/goose/contracts";
import { gooseTalkVoiceToolDefs, toRealtimeTools } from "@/lib/goose/toolsRegistry";
import {
  GooseCall,
  type GooseCallEvent,
  type GooseCallHandlers,
  type GooseToolResult,
} from "@/lib/gooseCall";
import { GooseVoiceEffects, type VoiceEffectChunk } from "./GooseVoiceEffects";
import { useGooseOptional } from "./GooseProvider";

const DECK_ONLY: GooseToolResult = { ok: false, message: "Not available on this call." };
const PREAMBLE =
  "[BRIEFING: this is what the person is looking at. Do not read it aloud unless asked; use it to answer their questions. You explain; you never decide or act.]";

type View = {
  phase: "connecting" | "live" | "ended";
  error: string | null;
  last: { role: "user" | "assistant"; text: string } | null;
  effects: VoiceEffectChunk[];
};

/** The contract component: exactly `GooseTalkProps`. */
export function GooseTalk(props: GooseTalkProps) {
  return <GooseTalkView {...props} />;
}

/** Same call, plus a slot for the bar's "Type instead" button. */
export function GooseTalkView(props: GooseTalkProps & { actions?: ReactNode }) {
  const { context, surface, approvalId, onEnd } = props;
  const goose = useGooseOptional();
  const voiceOff = goose?.settings?.user?.live_voice_enabled === false;
  const orgVoice = goose?.settings?.org?.voice ?? undefined;
  const key = `${contextKey(context)}|${approvalId ?? ""}`;

  const [view, setView] = useState<View>({ phase: "connecting", error: null, last: null, effects: [] });
  const callRef = useRef<GooseCall | null>(null);
  const lastMessageIdRef = useRef<string | null>(null);
  // Read inside the call's event handler; kept in refs so a re-render (a new
  // context object, a settings load) never restarts a live call.
  const live = useRef({
    context,
    surface,
    orgVoice,
    orgTools: goose?.settings?.org?.tools,
  });
  useEffect(() => {
    live.current = {
      context,
      surface,
      orgVoice,
      orgTools: goose?.settings?.org?.tools,
    };
  }, [context, surface, orgVoice, goose?.settings?.org?.tools]);

  useEffect(() => {
    if (voiceOff) return;
    let cancelled = false;
    let lastMark = 0;
    let stopped = false;

    const stopCall = (message: string | null) => {
      if (stopped) return;
      stopped = true;
      callRef.current?.stop();
      if (!cancelled) setView((v) => ({ ...v, phase: "ended", error: message ?? v.error }));
    };

    const report = (role: "user" | "assistant", text: string) => {
      const now = Date.now();
      const seconds = lastMark ? Math.max(0, Math.round((now - lastMark) / 1000)) : 0;
      lastMark = now;
      setView((v) => ({ ...v, last: { role, text } }));
      voiceTurn({
        client_msg_id: newClientMsgId(),
        role,
        text,
        context: live.current.context,
        surface: live.current.surface,
        seconds,
      })
        .then((r) => {
          lastMessageIdRef.current = r.message_id;
          if (r.remaining_voice_seconds <= 0) stopCall("Daily voice limit reached.");
        })
        .catch((e: unknown) => {
          // 429 = over the daily voice limit. Anything else is a missed log
          // line, not a reason to drop the call.
          if (e instanceof ApiRequestError && e.status === 429) {
            stopCall("Daily voice limit reached.");
          }
        });
    };

    const onEvent = (event: GooseCallEvent) => {
      if (cancelled) return;
      switch (event.type) {
        case "state":
          if (event.state === "live") {
            if (!lastMark) lastMark = Date.now();
            setView((v) => ({ ...v, phase: "live", error: null }));
          } else if (event.state === "error") {
            setView((v) => ({ ...v, phase: "ended", error: event.detail ?? v.error ?? "Call failed" }));
          } else if (event.state === "idle" && !stopped) {
            setView((v) => (v.phase === "live" ? { ...v, phase: "ended" } : v));
          }
          break;
        case "error":
          setView((v) => ({ ...v, error: event.message }));
          break;
        case "user_transcript":
          report("user", event.text);
          break;
        case "assistant_transcript":
          report("assistant", event.text);
          break;
        case "tool_call":
          if (event.effects?.length) {
            setView((v) => ({
              ...v,
              effects: [...v.effects, ...(event.effects as VoiceEffectChunk[])],
            }));
          }
          break;
        default:
          break;
      }
    };

    const handlers: GooseCallHandlers = {
      recordVerdict: () => DECK_ONLY,
      skipCard: () => DECK_ONLY,
      openDetail: () => DECK_ONLY,
      readCard: () => Promise.resolve(DECK_ONLY),
      executeRemoteTool: async (name, args, meta) => {
        const r = await voiceTool({
          name,
          args,
          context: live.current.context,
          surface: live.current.surface,
          approval_id: approvalId,
          source_message_id: lastMessageIdRef.current ?? undefined,
          tool_call_id: meta.callId,
        });
        return { ok: r.ok, message: r.message, data: r.result, effects: r.effects };
      },
      onEvent,
    };

    voiceBrief({ context: live.current.context, approval_id: approvalId })
      .then(async (brief) => {
        if (cancelled) return;
        const orgTools = live.current.orgTools;
        const mode = live.current.surface === "approval" || approvalId ? "approval_ask" : "main";
        const toolDefs = gooseTalkVoiceToolDefs({
          mode,
          orgTools: {
            create_task: orgTools?.create_task === true,
            show: orgTools?.show !== false,
          },
        });
        const call = new GooseCall(handlers, {
          instructions: brief.instructions,
          tools: toRealtimeTools(toolDefs),
          voice: brief.voice ?? live.current.orgVoice,
          contextPreamble: PREAMBLE,
        });
        callRef.current = call;
        await call.start();
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        const limit = e instanceof ApiRequestError && e.status === 429;
        setView((v) => ({
          ...v,
          phase: "ended",
          error: limit ? "Daily voice limit reached." : e instanceof Error ? e.message : String(e),
        }));
      });

    return () => {
      cancelled = true;
      callRef.current?.stop();
      callRef.current = null;
    };
    // `key` stands for context + approval; the rest is read through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, voiceOff]);

  function end() {
    callRef.current?.stop();
    callRef.current = null;
    onEnd();
  }

  const label = contextLabel(context);
  const isLive = !voiceOff && view.phase === "live";
  const text = voiceOff
    ? "Live voice is off in your Goose settings."
    : (view.error ??
      (view.phase === "live"
        ? `Listening… talking about ${label}`
        : view.phase === "ended"
          ? "Call ended."
          : `Connecting… ${label}`));

  return (
    <div className={`goose-talk${isLive ? " is-live" : ""}`} role="status">
      <svg className="goose-talk-wave" width="48" height="22" viewBox="0 0 64 32" aria-hidden="true">
        <g stroke="currentColor" strokeWidth="3" strokeLinecap="round">
          <path d="M6 12v8M16 6v20M26 2v28M36 8v16M46 4v24M56 12v8" />
        </g>
      </svg>
      <span className="goose-talk-text">{text}</span>
      {view.last && !voiceOff ? (
        <span className="goose-talk-last">
          {view.last.role === "user" ? "You: " : "Goose: "}
          {view.last.text}
        </span>
      ) : null}
      {view.effects.length > 0 ? <GooseVoiceEffects effects={view.effects} /> : null}
      {props.actions}
      <button type="button" className="goose-btn goose-btn-danger" onClick={end}>
        End
      </button>
    </div>
  );
}
