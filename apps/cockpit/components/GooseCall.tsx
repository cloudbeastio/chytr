"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  GooseCall as GooseCallSession,
  type GooseCallEvent,
  type GooseCallState,
  type GooseToolResult,
} from "@/lib/gooseCall";
import { logDeckEvent } from "@/lib/deckEvents";

/**
 * "Goose" live call — the phone-call UI (wave 6 / P5).
 *
 * the operator, 2026-07-24: *"I want voice to voice, should be like a phone call that is
 * started. I click the button and we just start talking."* One prominent
 * button starts a continuous speech-to-speech session with the Grok Voice
 * Agent; Goose is briefed on the card in front of the operator before the mic opens, and
 * re-briefed silently whenever the top card changes. Talking over him cuts him
 * off. A second tap hangs up.
 *
 * This component owns **rendering and logging only** — the protocol lives in
 * `lib/gooseCall.ts` (framework-free). It mounts ALONGSIDE `VoiceControls.tsx`;
 * push-to-talk and read-aloud remain untouched as the fallback tier, exactly as
 * the build brief requires.
 *
 * **A spoken verdict carries no special authority.** Every tool the model can
 * call is executed here against callback props that `SwipeDeck.tsx` wires to
 * the deck's own `commitVerdict`/`skip`/`expand` — the same 5s-undo
 * `PATCH /cockpit/api/approvals/[id]` path a swipe or a keyboard press takes,
 * tagged `input_mode: "voice"`. This component never PATCHes anything itself.
 *
 * Integration patterns ported from the reference web client's working voice agent
 * (`components/voice/VoiceAgentModal.tsx`, cited `VAM:` below):
 * the session lives in a `useRef` and is constructed fresh per call; `start()`
 * is called ONLY from the button's `onClick`, never from an effect (that is the
 * entire React-StrictMode defense — a double-invoked mount effect structurally
 * cannot open two sockets); `error` is a restartable state, not a dead end; and
 * live handler bodies read props through refs rather than closing over them,
 * because the handler object is captured once for the session's lifetime.
 */

export type GooseCallVerdictStatus = "approved" | "rejected";

export interface GooseCallProps {
  /** The deck's current top card id, or `null` when the deck is empty/loading.
   * Drives the re-brief effect and stamps the deck_events rows. */
  approvalId: string | null;
  /** The top card's `item_type`, for the deck_events ledger. */
  itemType?: string | null;
  /** → `commitVerdict(top, status, "voice", note)`. MUST return ok:false when
   * there is no card on top. */
  onRecordVerdict: (args: { status: GooseCallVerdictStatus; note?: string }) => GooseToolResult;
  /** → the deck's `skip()`. */
  onSkipCard: () => GooseToolResult;
  /** → the deck's `expand(top)`. */
  onOpenDetail: () => GooseToolResult;
}

type TranscriptLine = { id: string; role: "user" | "goose"; text: string };

/** VAM:724-737 — the same status→label map the proven UI renders. */
const STATE_LABEL: Record<GooseCallState, string> = {
  idle: "Ready",
  fetching_token: "Getting token…",
  connecting: "Connecting…",
  handshaking: "Preparing session…",
  live: "Listening",
  stopping: "Ending…",
  error: "Error",
};

/** Cap the visible transcript (VAM:164-172 keeps 20). */
const MAX_LINES = 20;

let lineSeq = 0;
function nextLineId(): string {
  lineSeq += 1;
  return `gl-${lineSeq}`;
}

export default function GooseCall({
  approvalId,
  itemType,
  onRecordVerdict,
  onSkipCard,
  onOpenDetail,
}: GooseCallProps) {
  const [state, setState] = useState<GooseCallState>("idle");
  const [detail, setDetail] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [lines, setLines] = useState<TranscriptLine[]>([]);
  /** In-flight assistant text (VAM:55) — shown italic below the committed list
   * and replaced in place when the merged line commits. */
  const [streaming, setStreaming] = useState("");
  const [muted, setMuted] = useState(false);

  const sessionRef = useRef<GooseCallSession | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  // --- refs the long-lived session handlers read through (VAM gotcha (a)) ---
  const approvalIdRef = useRef<string | null>(approvalId);
  const itemTypeRef = useRef<string | null | undefined>(itemType);
  const onRecordVerdictRef = useRef(onRecordVerdict);
  const onSkipCardRef = useRef(onSkipCard);
  const onOpenDetailRef = useRef(onOpenDetail);
  useEffect(() => {
    approvalIdRef.current = approvalId;
    itemTypeRef.current = itemType;
    onRecordVerdictRef.current = onRecordVerdict;
    onSkipCardRef.current = onSkipCard;
    onOpenDetailRef.current = onOpenDetail;
  }, [approvalId, itemType, onRecordVerdict, onSkipCard, onOpenDetail]);

  /** The utterance awaiting its answer, with the card that was in front of the operator
   * AT UTTERANCE TIME — so a deck_events row is attributed to the card he was
   * actually asking about, even if the deck advanced before Goose replied. */
  const pendingUtteranceRef = useRef<{ text: string; approvalId: string | null; itemType: string | null } | null>(
    null,
  );
  /** Grounding text already injected, keyed by approval id — avoids re-fetching
   * and re-injecting the same briefing when React re-renders. */
  const briefedRef = useRef<string | null>(null);

  const pushLine = useCallback((role: "user" | "goose", text: string) => {
    const clean = text.trim();
    if (!clean) return;
    setLines((prev) => {
      // Dedupe against the immediately preceding line (VAM:164-172).
      const last = prev[prev.length - 1];
      if (last && last.role === role && last.text === clean) return prev;
      return [...prev.slice(-(MAX_LINES - 1)), { id: nextLineId(), role, text: clean }];
    });
  }, []);

  /** Fetch the card briefing and hand it to the session. */
  const briefSession = useCallback(async (id: string | null) => {
    const session = sessionRef.current;
    if (!session || !id) return;
    try {
      const res = await fetch(`/cockpit/api/deck/ground?approval_id=${encodeURIComponent(id)}`, {
        credentials: "same-origin",
      });
      const body = (await res.json()) as { ok?: boolean; grounding?: string; error?: string };
      if (!res.ok || !body.ok || !body.grounding) return;
      // Guard against an out-of-order response for a card we've moved past.
      if (approvalIdRef.current !== id) return;
      briefedRef.current = id;
      session.injectContext(body.grounding);
    } catch {
      // A failed brief must never break the call — Goose simply has less
      // context and will say so rather than invent (per its instructions).
    }
  }, []);

  const handleEvent = useCallback(
    (evt: GooseCallEvent) => {
      switch (evt.type) {
        case "state": {
          setState(evt.state);
          setDetail(evt.detail);
          if (evt.state === "error" && evt.detail) setError(evt.detail);
          if (evt.state === "idle") {
            setStreaming("");
            pendingUtteranceRef.current = null;
          }
          return;
        }
        case "user_transcript": {
          pushLine("user", evt.text);
          pendingUtteranceRef.current = {
            text: evt.text,
            approvalId: approvalIdRef.current,
            itemType: itemTypeRef.current ?? null,
          };
          return;
        }
        case "assistant_delta": {
          setStreaming((prev) => prev + evt.delta);
          return;
        }
        case "assistant_clear": {
          setStreaming("");
          return;
        }
        case "assistant_transcript": {
          setStreaming("");
          pushLine("goose", evt.text);
          // ---- decision exhaust (design doc §5 / Layer-0 principle 4) ----
          // One `chat_question` row per completed exchange, exactly like the
          // wave-5 push-to-talk Q&A path: the question in `text`, the spoken
          // answer in `detail.answer`, `input_mode: "voice"`. Tool-driven
          // verdicts are already logged by `commitVerdict`/`firePatch` in
          // SwipeDeck — never logged twice here.
          const pending = pendingUtteranceRef.current;
          if (pending) {
            pendingUtteranceRef.current = null;
            logDeckEvent({
              event_type: "chat_question",
              approval_id: pending.approvalId,
              item_type: pending.itemType,
              input_mode: "voice",
              text: pending.text,
              detail: { answer: evt.text, surface: "goose_call" },
            });
          }
          return;
        }
        case "tool_call": {
          // Surface the action inline so the operator sees what Goose just did without
          // looking away from the card.
          pushLine("goose", `▸ ${evt.name}: ${evt.result.message}`);
          return;
        }
        case "error": {
          // Transient by design (VAM:693) — shown inline, the call continues.
          setError(evt.message);
          return;
        }
      }
    },
    [pushLine],
  );

  const startCall = useCallback(() => {
    setError(null);
    setLines([]);
    setStreaming("");
    briefedRef.current = null;
    pendingUtteranceRef.current = null;

    // A fresh session per call (VAM:695) — never reuse a stopped one.
    const session = new GooseCallSession({
      recordVerdict: (args) => onRecordVerdictRef.current(args),
      skipCard: () => onSkipCardRef.current(),
      openDetail: () => onOpenDetailRef.current(),
      readCard: async () => {
        const id = approvalIdRef.current;
        if (!id) return { ok: false, message: "no card is selected right now" };
        try {
          const res = await fetch(`/cockpit/api/deck/ground?approval_id=${encodeURIComponent(id)}`, {
            credentials: "same-origin",
          });
          const body = (await res.json()) as { ok?: boolean; grounding?: string; error?: string };
          if (!res.ok || !body.ok || !body.grounding) {
            return { ok: false, message: body?.error || "could not load the card briefing" };
          }
          return { ok: true, message: body.grounding };
        } catch (e) {
          return { ok: false, message: e instanceof Error ? e.message : String(e) };
        }
      },
      onEvent: handleEvent,
    });
    sessionRef.current = session;
    setMuted(false);

    // Pre-load the briefing so it is injected the moment the socket is ready.
    void briefSession(approvalIdRef.current);
    void session.start();
  }, [handleEvent, briefSession]);

  const hangUp = useCallback(() => {
    const session = sessionRef.current;
    sessionRef.current = null; // null synchronously (VAM:181) — double-stop safe
    session?.stop();
    setStreaming("");
    pendingUtteranceRef.current = null;
  }, []);

  const toggleMute = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    setMuted((prev) => {
      const next = !prev;
      session.setMuted(next);
      return next;
    });
  }, []);

  // Re-brief on every top-card change while the call is live, so Goose is
  // ALWAYS already briefed on the card in front of the operator.
  useEffect(() => {
    if (state !== "live") return;
    if (!approvalId) return;
    if (briefedRef.current === approvalId) return;
    void briefSession(approvalId);
  }, [approvalId, state, briefSession]);

  // Keep the transcript pinned to the newest line.
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines, streaming]);

  // Hang up on unmount and on page teardown. (The reference implementation has
  // no unmount cleanup and leaks a live AudioContext + mic tracks on a dropped
  // socket — an explicit gotcha in that code. Not repeated here.)
  useEffect(() => {
    function onPageHide() {
      sessionRef.current?.stop();
      sessionRef.current = null;
    }
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      sessionRef.current?.stop();
      sessionRef.current = null;
    };
  }, []);

  const connecting = state === "fetching_token" || state === "connecting" || state === "handshaking";
  const live = state === "live";
  const stopping = state === "stopping";

  return (
    <div className="goose-call">
      <style>{GOOSE_CALL_STYLE}</style>

      <div className="goose-call-bar">
        {live ? (
          <button type="button" className="goose-btn goose-btn-end" onClick={hangUp} title="Hang up">
            <span className="goose-dot goose-dot-live" aria-hidden="true" />
            Hang up
          </button>
        ) : connecting || stopping ? (
          <button type="button" className="goose-btn goose-btn-wait" disabled>
            <span className="goose-dot goose-dot-wait" aria-hidden="true" />
            {STATE_LABEL[state]}
          </button>
        ) : (
          // `error` is restartable, not a dead end (VAM:1168).
          <button
            type="button"
            className="goose-btn goose-btn-call"
            onClick={startCall}
            title="Start a live call with Goose"
          >
            <span className="goose-dot" aria-hidden="true" />
            Call Goose
          </button>
        )}

        {live ? (
          <button
            type="button"
            className={`goose-btn goose-btn-mute${muted ? " is-muted" : ""}`}
            onClick={toggleMute}
            aria-pressed={muted}
            title={muted ? "Unmute microphone" : "Mute microphone"}
          >
            {muted ? "Unmute" : "Mute"}
          </button>
        ) : null}

        <span className="goose-status">
          {STATE_LABEL[state]}
          {detail ? ` · ${detail}` : ""}
        </span>
      </div>

      {live || lines.length || streaming ? (
        <div className="goose-transcript" ref={listRef} aria-live="polite">
          {lines.map((l) => (
            <div key={l.id} className={`goose-line goose-line-${l.role}`}>
              <span className="goose-line-label">{l.role === "user" ? "You" : "Goose"}</span>
              <p className="goose-line-text">{l.text}</p>
            </div>
          ))}
          {streaming ? (
            <div className="goose-line goose-line-goose goose-line-streaming">
              <span className="goose-line-label">Goose</span>
              <p className="goose-line-text">{streaming}</p>
            </div>
          ) : null}
          {live && !lines.length && !streaming ? (
            <p className="goose-hint">Connected — just start talking.</p>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <div className="goose-error" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}

/** Component-scoped styles, mirroring the `<style>{CONST}</style>` pattern
 * `components/VoiceControls.tsx` already uses. Colors come from the existing
 * `app/globals.css` design tokens so this matches the deck. */
const GOOSE_CALL_STYLE = `
.goose-call { margin-top: 0.75rem; display: flex; flex-direction: column; gap: 0.5rem; }
.goose-call-bar { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }

.goose-btn {
  display: inline-flex; align-items: center; gap: 0.45rem;
  border-radius: 999px; border: 1px solid var(--border, #2a2a30);
  padding: 0.5rem 1.05rem; font-size: 0.9rem; font-weight: 600;
  cursor: pointer; background: var(--surface, #17171c); color: var(--text, #e8e8ec);
  transition: background 120ms ease, border-color 120ms ease, opacity 120ms ease;
}
.goose-btn:disabled { cursor: default; opacity: 0.7; }

.goose-btn-call { background: var(--accent, #4f7cff); border-color: transparent; color: var(--accent-ink, #fff); }
.goose-btn-call:hover { filter: brightness(1.08); }
.goose-btn-end { background: var(--crit, #d9455f); border-color: transparent; color: #fff; }
.goose-btn-end:hover { filter: brightness(1.08); }
.goose-btn-mute { padding: 0.5rem 0.85rem; font-weight: 500; }
.goose-btn-mute.is-muted { border-color: var(--warn, #d9a441); color: var(--warn, #d9a441); }

.goose-dot { width: 0.5rem; height: 0.5rem; border-radius: 50%; background: currentColor; }
.goose-dot-live { animation: goose-pulse 1.4s ease-in-out infinite; }
.goose-dot-wait { opacity: 0.55; animation: goose-pulse 1s linear infinite; }
@keyframes goose-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.25; } }
@media (prefers-reduced-motion: reduce) {
  .goose-dot-live, .goose-dot-wait { animation: none; }
}

.goose-status { font-size: 0.78rem; color: var(--text-dim, #9a9aa5); }

.goose-transcript {
  max-height: 15rem; overflow-y: auto;
  border: 1px solid var(--border, #2a2a30); border-radius: 0.75rem;
  padding: 0.6rem 0.75rem; background: var(--surface-2, #121216);
  display: flex; flex-direction: column; gap: 0.5rem;
}
.goose-line { display: flex; flex-direction: column; gap: 0.1rem; }
.goose-line-label {
  font-size: 0.68rem; text-transform: uppercase; letter-spacing: 0.05em;
  color: var(--text-dim, #9a9aa5);
}
.goose-line-text { margin: 0; font-size: 0.88rem; line-height: 1.45; white-space: pre-wrap; }
.goose-line-user .goose-line-text { color: var(--accent, #4f7cff); }
.goose-line-streaming .goose-line-text { font-style: italic; opacity: 0.82; }
.goose-hint { margin: 0; font-size: 0.82rem; color: var(--text-dim, #9a9aa5); }

.goose-error {
  border: 1px solid var(--crit, #d9455f); border-radius: 0.6rem;
  padding: 0.45rem 0.7rem; font-size: 0.82rem; color: var(--crit, #d9455f);
  background: color-mix(in srgb, var(--crit, #d9455f) 8%, transparent);
}
`;
