"use client";

/**
 * "Goose" drive-mode voice controls — turn-based push-to-talk verdicts, card
 * read-aloud, and (wave 5) spoken Q&A about the current card (design doc
 * §6.4/§7 P4-voice, `(internal design doc)`).
 *
 * **Wave-5 flow is the operator's simplified directive (2026-07-24, human correction —
 * highest precedence), which supersedes the original wave-5 build brief's
 * question-word/"?" detection heuristic and its three-button
 * unrecognized-transcript panel:** run the verb grammar first; if it matches
 * ANY verb, act on it. ANYTHING else is treated as a question about the
 * current card — no separate detection, no fallback panel, no extra tap. "So
 * what's going on here" just gets a spoken explanation.
 *
 * Turn-based only (REVIEW-FIX #1): every interaction here is a discrete
 * record→POST→transcribe→act, POST→synthesize→play, or POST→answer→play
 * round-trip. There is no persistent socket, no streaming STT, and no
 * client-held xAI/Anthropic credential — this component only ever talks to
 * `/cockpit/api/voice/transcribe`, `/cockpit/api/voice/tts`, and (wave 5)
 * `/cockpit/api/deck/chat` (all session-gated Next.js routes; see
 * `lib/voice.ts` / `lib/deckChat.ts` for the server-side calls). It never
 * calls `/cockpit/api/voice/session` — that route is the P5 foundation, not
 * consumed by this drive-mode component.
 *
 * A spoken verdict does not carry its own authority: this component only
 * ever invokes the SAME callback props the deck's swipe/keyboard/tap paths
 * use (`onApprove`/`onReject`/`onSkip`/`onDetail`/`onNote`) — the caller
 * (`SwipeDeck.tsx`) wires those to the exact same `commitVerdict`/`expand`/
 * `skip` functions with `input_mode: "voice"`, so a voice verdict rides the
 * identical 5s-undo `approvals` PATCH path as every other input mode. This
 * component never PATCHes `approvals` directly and never decides a verdict
 * on its own — it only classifies WHAT WAS SAID. The wave-5 question path is
 * the same discipline extended to Q&A: it only ever calls the existing
 * READ-ONLY `/cockpit/api/deck/chat` route (the same one `CardChat.tsx`
 * calls) — it has no mutation authority of its own.
 *
 * Verb grammar (case-insensitive; a leading "note ..."/"note:" is checked
 * FIRST, then the remaining verbs are checked in this fixed priority order —
 * the first one whose word appears anywhere in the utterance wins; a
 * transcript that is empty after trimming is silently ignored — no verb, no
 * question, no dispatch):
 *   1. /^note[:\s]+(.+)$/          → onNote(rest of the transcript)
 *   2. "approve" | "approved" | "yes" → onApprove(), then end the session
 *   3. "reject" | "rejected" | "no"   → onReject(), then end the session
 *   4. "skip" | "next"                → onSkip(), then end the session
 *   5. "detail" | "more" | "tell me more" → onDetail() (session stays open)
 *   otherwise (ANY other non-empty transcript) → treated as a question about
 *     the current card, routed straight to Ask Goose (`askQuestion`) — no
 *     detection heuristic, no confirmation tap.
 *
 * ONE SESSION PER APPROVAL (the operator, 2026-07-24): the Q&A bubble stack + history
 * sent to `/cockpit/api/deck/chat` are scoped to exactly one approval at a
 * time. `endSession()` (stop any playing TTS, clear the bubble stack, clear
 * "answering" state, and bump `sessionTokenRef` so any still-in-flight
 * request from the old session is discarded on arrival) fires on: (a) the
 * top card changing for ANY reason (undo, refetch, a verdict/skip already
 * shifting the queue — the existing `card?.id` effect), AND (b) explicitly,
 * synchronously, the instant a voice-driven approve/reject/skip verb
 * dispatches — belt-and-suspenders so the session visibly ends in the same
 * tick as the verdict rather than waiting on the next render's props. A
 * fresh card always starts a fresh, empty session.
 *
 * ASK FLOW (wave 5): a routed question POSTs to the existing card-scoped
 * `/cockpit/api/deck/chat` route (`approval_id: card.id`, `voice: true` —
 * `lib/deckChat.ts`'s `answerCardQuestion` then asks for a short, speakable
 * answer) along with up to `MAX_HISTORY_TURNS` prior turns for THIS card's
 * open session. The exchange renders as a compact bubble stack above the
 * mic (`voice-qa`, scrollable, auto-scrolled to the latest turn) and, on a
 * successful answer, is spoken via `/cockpit/api/voice/tts` — the SPOKEN
 * text is truncated at a sentence boundary under `MAX_TTS_CHARS` (the
 * route's cap) while the bubble shows the FULL untruncated answer. The mic
 * is disabled (with a spinner bubble) while an answer is pending, and any
 * live playback is stopped before a new question is asked or a new
 * hold-to-talk begins.
 *
 * SAVED PER APPROVAL (the operator, 2026-07-24): every completed exchange — success
 * or failure — is logged AFTER the response returns (so question+answer land
 * in ONE event) via `logDeckEvent({ event_type: "chat_question",
 * approval_id, input_mode: "voice", text: <question>, detail: { answer } |
 * detail: { error } })`. `deck_events` is append-only and queryable by
 * `approval_id`, so this durably saves every voice Q&A against its approval
 * with zero schema change — the answer/error rides the existing `detail`
 * jsonb column. The log call fires unconditionally against the approval the
 * question was actually asked about, even if the UI has since moved on to a
 * new card/session (the bubble-stack UI update is separately guarded by
 * `sessionTokenRef` so a stale response never repaints or speaks over a new
 * session — but it still gets logged against the right approval). On a
 * `{ok:false}` from the chat route — including the "chat not configured
 * (no Anthropic key in Settings > Integrations)" degrade — the error text renders in the
 * bubble (when still current) and is NEVER sent to TTS.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { IconGooseReadAloud, IconGooseTalk } from "@/components/gooseIcons";
import { logDeckEvent } from "@/lib/deckEvents";

export type VoiceCard = {
  id: string;
  title: string;
  issue: string;
  conclusion: string;
};

export interface VoiceControlsProps {
  /** The deck's current top card, or `null` when the deck is empty/loading.
   * Read-aloud stops immediately whenever `card?.id` changes; the wave-5 Q&A
   * session (bubble stack + history) ends on the same transition. */
  card: VoiceCard | null;
  onApprove: () => void;
  onReject: () => void;
  onSkip: () => void;
  onDetail: () => void;
  /** Recognized "note ..." verb — SwipeDeck decides what this means
   * (approve-with-note vs. attach-to-pending-toast), this component only
   * forwards the text. */
  onNote: (text: string) => void;
}

/** Mirrors the server route's cap (`app/cockpit/api/voice/tts/route.ts`,
 * `MAX_TTS_CHARS`) so a long card — or a long spoken chat answer (wave 5) —
 * doesn't round-trip to a 400. Read-aloud truncates hard at this length;
 * the wave-5 spoken answer truncates at a sentence boundary under it
 * (`truncateForSpeech`) — either way, never sent over the cap. */
const MAX_TTS_CHARS = 600;

/** Wave 5 — per-session Q&A history cap sent to `/cockpit/api/deck/chat`,
 * matching that route's own `MAX_HISTORY_TURNS` (it slices to the same
 * number server-side, so this only avoids sending dead weight). */
const MAX_HISTORY_TURNS = 10;

type VerbResult =
  | { type: "approve" }
  | { type: "reject" }
  | { type: "skip" }
  | { type: "detail" }
  | { type: "note"; text: string }
  | { type: "question" };

function parseVerb(text: string): VerbResult {
  const lower = text.toLowerCase();

  const noteMatch = /^note[:\s]+(.+)$/i.exec(text);
  if (noteMatch && noteMatch[1].trim()) {
    return { type: "note", text: noteMatch[1].trim() };
  }

  if (/\b(approve|approved|yes)\b/.test(lower)) return { type: "approve" };
  if (/\b(reject|rejected|no)\b/.test(lower)) return { type: "reject" };
  if (/\b(skip|next)\b/.test(lower)) return { type: "skip" };
  if (/\b(detail|more|tell me more)\b/.test(lower)) return { type: "detail" };

  // the operator's directive: anything else is a question about the current card —
  // no detection heuristic, no fallback panel.
  return { type: "question" };
}

function buildReadAloudText(card: VoiceCard): string {
  const parts = [card.title, card.issue, card.conclusion].filter((s) => Boolean(s && s.trim()));
  const text = parts.join(". ");
  return text.length > MAX_TTS_CHARS ? `${text.slice(0, MAX_TTS_CHARS - 3)}...` : text;
}

/** Wave 5 — truncate a chat ANSWER for TTS at a sentence boundary under
 * `max`, so a multi-sentence answer doesn't get clipped mid-word. Falls back
 * to a hard `...` truncation only when no sentence boundary exists before
 * `max`. The caller always shows the FULL, untruncated text in the bubble —
 * this only bounds what gets spoken. */
function truncateForSpeech(text: string, max: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const slice = trimmed.slice(0, max);
  const enders = [". ", "! ", "? "];
  let cut = -1;
  for (const e of enders) {
    const idx = slice.lastIndexOf(e);
    if (idx > cut) cut = idx;
  }
  // Also allow a sentence-ending punctuation mark landing exactly at the cap
  // (no trailing space, since we sliced mid-string).
  if (cut < 0 && /[.!?]$/.test(slice)) cut = slice.length - 1;
  if (cut > 0) return slice.slice(0, cut + 1).trim();
  return `${slice.slice(0, Math.max(0, max - 3)).trim()}...`;
}

function pickRecordingMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return undefined;
  }
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
  return candidates.find((c) => MediaRecorder.isTypeSupported(c));
}

function randomId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `local-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/** Wave 5 — one turn in the card-scoped spoken Q&A bubble stack. `error` is a
 * UI-only role (never sent back to the API as history). */
type QaRole = "user" | "assistant" | "error";
type QaTurn = { id: string; role: QaRole; text: string };

type DeckChatApiResponse = { ok: true; answer: string } | { ok: false; error: string };

export default function VoiceControls({ card, onApprove, onReject, onSkip, onDetail, onNote }: VoiceControlsProps) {
  const [micSupported, setMicSupported] = useState(true);
  const [micDenied, setMicDenied] = useState(false);
  const [notConfigured, setNotConfigured] = useState(false);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Wave 5 — one Q&A session's worth of state (cleared by `endSession`).
  const [qaTurns, setQaTurns] = useState<QaTurn[]>([]);
  const [askPending, setAskPending] = useState(false);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const qaListRef = useRef<HTMLDivElement | null>(null);
  /** Bumped by every `endSession()` — guards a still-in-flight `/deck/chat`
   * response from repainting/speaking into a session that has since ended
   * (new card, or a verdict/skip that ended THIS card's session). The
   * response is still logged against its approval either way — this only
   * gates the UI repaint/speak. */
  const sessionTokenRef = useRef(0);

  useEffect(() => {
    const supported =
      typeof navigator !== "undefined" &&
      typeof navigator.mediaDevices?.getUserMedia === "function" &&
      typeof MediaRecorder !== "undefined";
    setMicSupported(supported);
  }, []);

  const revokeAudioUrl = useCallback(() => {
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
  }, []);

  const stopSpeaking = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current = null;
    }
    revokeAudioUrl();
    setSpeaking(false);
  }, [revokeAudioUrl]);

  /** One session per approval (the operator, 2026-07-24): stop any playing TTS, clear
   * the bubble stack, clear the "answering" flag, and invalidate any
   * in-flight ask so it can't repaint/speak once it resolves. */
  const endSession = useCallback(() => {
    sessionTokenRef.current += 1;
    stopSpeaking();
    setQaTurns([]);
    setAskPending(false);
  }, [stopSpeaking]);

  // A new top card always starts a fresh session — covers undo, refetch, and
  // (belt-and-suspenders with the explicit call in dispatchVerb below) a
  // verdict/skip that already shifted the queue.
  useEffect(() => {
    endSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card?.id]);

  useEffect(() => {
    const el = qaListRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [qaTurns, askPending]);

  // Cleanup on unmount — kill any live mic stream + playing audio.
  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      stopSpeaking();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Shared TTS play path for both card read-aloud and a spoken chat answer
   * (wave 5) — a single fetch→blob→Audio round-trip so the two callers don't
   * duplicate the playback plumbing. */
  const playSpokenText = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || notConfigured) return;
      stopSpeaking();
      setError(null);
      setSpeaking(true);
      try {
        const res = await fetch("/cockpit/api/voice/tts", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: trimmed }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          const msg = body?.error || `read-aloud failed (HTTP ${res.status})`;
          if (/not configured/i.test(msg)) setNotConfigured(true);
          setError(msg);
          setSpeaking(false);
          return;
        }
        const buf = await res.arrayBuffer();
        const mime = res.headers.get("content-type") || "audio/mpeg";
        const blob = new Blob([buf], { type: mime });
        const url = URL.createObjectURL(blob);
        audioUrlRef.current = url;
        const audio = new Audio(url);
        audio.onended = () => stopSpeaking();
        audio.onerror = () => {
          setError("playback failed");
          stopSpeaking();
        };
        audioRef.current = audio;
        await audio.play();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setSpeaking(false);
      }
    },
    [notConfigured, stopSpeaking],
  );

  const handleReadAloud = useCallback(() => {
    if (!card || notConfigured || speaking) return;
    const text = buildReadAloudText(card);
    if (!text.trim()) return;
    void playSpokenText(text);
  }, [card, notConfigured, speaking, playSpokenText]);

  /** Wave 5 — route one spoken question through the existing card-scoped
   * `/cockpit/api/deck/chat` route with `voice: true`, render the exchange
   * in the bubble stack, speak the answer, and durably log the completed
   * exchange against the approval regardless of whether the UI is still on
   * this session by the time the response lands. */
  const askQuestion = useCallback(
    async (rawQuestion: string) => {
      const question = rawQuestion.trim();
      if (!question || !card || askPending) return;
      const askedCardId = card.id;
      const token = sessionTokenRef.current;

      setError(null);
      stopSpeaking();

      const historyForRequest = qaTurns
        .filter((t) => t.role === "user" || t.role === "assistant")
        .slice(-MAX_HISTORY_TURNS)
        .map((t) => ({ role: t.role as "user" | "assistant", content: t.text }));

      setQaTurns((prev) => [...prev, { id: randomId(), role: "user", text: question }]);
      setAskPending(true);

      const stillCurrent = () => sessionTokenRef.current === token;

      try {
        const res = await fetch("/cockpit/api/deck/chat", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            approval_id: askedCardId,
            question,
            history: historyForRequest,
            voice: true,
          }),
        });
        const body = (await res.json().catch(() => null)) as DeckChatApiResponse | null;

        if (!body) {
          const msg = `chat request failed (HTTP ${res.status})`;
          if (stillCurrent()) setQaTurns((prev) => [...prev, { id: randomId(), role: "error", text: msg }]);
          logDeckEvent({
            event_type: "chat_question",
            approval_id: askedCardId,
            input_mode: "voice",
            text: question,
            detail: { error: msg },
          });
          return;
        }
        if (!body.ok) {
          // Covers BOTH the "chat not configured (no Anthropic key in Settings > Integrations)"
          // degrade the build spec calls out by name AND every other chat
          // failure — no clean answer text exists to speak in either case.
          if (stillCurrent()) setQaTurns((prev) => [...prev, { id: randomId(), role: "error", text: body.error }]);
          logDeckEvent({
            event_type: "chat_question",
            approval_id: askedCardId,
            input_mode: "voice",
            text: question,
            detail: { error: body.error },
          });
          return;
        }

        // Saved per approval (the operator, 2026-07-24) — logged AFTER the answer
        // returns so question + answer land in one event, unconditionally
        // against the approval this was actually asked about.
        logDeckEvent({
          event_type: "chat_question",
          approval_id: askedCardId,
          input_mode: "voice",
          text: question,
          detail: { answer: body.answer },
        });

        if (stillCurrent()) {
          setQaTurns((prev) => [...prev, { id: randomId(), role: "assistant", text: body.answer }]);
          void playSpokenText(truncateForSpeech(body.answer, MAX_TTS_CHARS));
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (stillCurrent()) setQaTurns((prev) => [...prev, { id: randomId(), role: "error", text: msg }]);
        logDeckEvent({
          event_type: "chat_question",
          approval_id: askedCardId,
          input_mode: "voice",
          text: question,
          detail: { error: msg },
        });
      } finally {
        if (stillCurrent()) setAskPending(false);
      }
    },
    [card, askPending, qaTurns, stopSpeaking, playSpokenText],
  );

  const dispatchVerb = useCallback(
    (transcript: string) => {
      const trimmed = transcript.trim();
      if (!trimmed) return; // nothing spoken/transcribed — silently ignore
      const verb = parseVerb(trimmed);
      switch (verb.type) {
        case "approve":
          onApprove();
          endSession();
          break;
        case "reject":
          onReject();
          endSession();
          break;
        case "skip":
          onSkip();
          endSession();
          break;
        case "detail":
          onDetail();
          break;
        case "note":
          onNote(verb.text);
          break;
        case "question":
          void askQuestion(trimmed);
          break;
      }
    },
    [onApprove, onReject, onSkip, onDetail, onNote, askQuestion, endSession],
  );

  const handleRecordingStop = useCallback(
    async (mime: string) => {
      const blob = new Blob(chunksRef.current, { type: mime || "audio/webm" });
      chunksRef.current = [];
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      if (!blob.size) return;

      setBusy(true);
      setError(null);
      try {
        const res = await fetch("/cockpit/api/voice/transcribe", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": blob.type || "audio/webm" },
          body: blob,
        });
        const body = (await res.json().catch(() => null)) as { ok?: boolean; text?: string; error?: string } | null;
        if (!res.ok || !body) {
          setError(body?.error || `transcription failed (HTTP ${res.status})`);
          return;
        }
        if (!body.ok) {
          const msg = body.error || "transcription failed";
          if (/not configured/i.test(msg)) setNotConfigured(true);
          setError(msg);
          return;
        }
        dispatchVerb(body.text || "");
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [dispatchVerb],
  );

  const startRecording = useCallback(async () => {
    if (!micSupported || notConfigured || recording || busy || askPending) return;
    setError(null);
    // A new hold-to-talk interrupts any card read-aloud or spoken chat answer
    // still playing (wave 5 extends this to the Q&A playback path too).
    stopSpeaking();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      setMicDenied(false);
      streamRef.current = stream;
      const mimeType = pickRecordingMimeType();
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      chunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size) chunksRef.current.push(e.data);
      };
      recorder.onstop = () => {
        void handleRecordingStop(recorder.mimeType || mimeType || "audio/webm");
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch {
      setMicDenied(true);
      setError("Microphone access denied — allow mic access to use push-to-talk.");
    }
  }, [micSupported, notConfigured, recording, busy, askPending, stopSpeaking, handleRecordingStop]);

  const stopRecording = useCallback(() => {
    const rec = recorderRef.current;
    if (rec && rec.state !== "inactive") rec.stop();
    recorderRef.current = null;
    setRecording(false);
  }, []);

  const micDisabled = !micSupported || notConfigured || micDenied || busy || askPending;
  const micTitle = !micSupported
    ? "Push-to-talk isn't supported in this browser"
    : notConfigured
      ? "Voice isn't configured (missing xAI key)"
      : micDenied
        ? "Microphone access denied — check browser permissions"
        : askPending
          ? "Goose is answering — one moment"
          : recording
            ? "Release to send"
            : "Hold to talk to Goose";
  const readAloudDisabled = !card || notConfigured;
  const readAloudTitle = notConfigured
    ? "Voice isn't configured (missing xAI key)"
    : !card
      ? "No card to read"
      : speaking
        ? "Stop reading"
        : "Read this card aloud";

  return (
    <div className="voice-controls">
      <style>{VOICE_CONTROLS_STYLE}</style>

      {qaTurns.length ? (
        <div className="voice-qa" ref={qaListRef} aria-live="polite">
          {qaTurns.map((t) => (
            <div key={t.id} className={`voice-qa-msg voice-qa-msg-${t.role}`}>
              <span className="voice-qa-label">
                {t.role === "user" ? "You" : t.role === "assistant" ? "Goose" : "Error"}
              </span>
              <p className="voice-qa-text">{t.text}</p>
            </div>
          ))}
          {askPending ? (
            <div className="voice-qa-msg voice-qa-msg-assistant voice-qa-pending">
              <span className="voice-qa-label">Goose</span>
              <p className="voice-qa-text">Thinking…</p>
            </div>
          ) : null}
        </div>
      ) : null}

      <button
        type="button"
        className={`btn voice-btn${recording ? " voice-btn-recording" : ""}`}
        disabled={micDisabled}
        title={micTitle}
        aria-label="Push to talk to Goose"
        aria-pressed={recording}
        onPointerDown={(e) => {
          e.preventDefault();
          void startRecording();
        }}
        onPointerUp={stopRecording}
        onPointerLeave={() => {
          if (recording) stopRecording();
        }}
        onPointerCancel={() => {
          if (recording) stopRecording();
        }}
      >
        {recording
          ? "● Recording — release to send"
          : busy
            ? "Transcribing…"
            : askPending
              ? "Goose is answering…"
              : (
                  <span className="voice-btn-label">
                    <IconGooseTalk size={16} />
                    Hold to talk
                  </span>
                )}
      </button>

      <button
        type="button"
        className={`btn voice-btn${speaking ? " voice-btn-speaking" : ""}`}
        disabled={readAloudDisabled}
        title={readAloudTitle}
        aria-label="Read this card aloud"
        onClick={() => (speaking ? stopSpeaking() : handleReadAloud())}
      >
        {speaking ? (
          "■ Stop"
        ) : (
          <span className="voice-btn-label">
            <IconGooseReadAloud size={16} />
            Read aloud
          </span>
        )}
      </button>

      {error ? <div className="voice-error">{error}</div> : null}
    </div>
  );
}

const VOICE_CONTROLS_STYLE = `
.voice-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  margin-top: 0.5rem;
  width: 100%;
}
.voice-btn-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.voice-btn {
  font-size: 0.78rem;
  padding: 0.35rem 0.7rem;
}
.voice-btn-recording {
  color: var(--crit);
  border-color: var(--crit);
}
.voice-btn-speaking {
  color: var(--accent);
  border-color: var(--accent);
}
.voice-error {
  flex-basis: 100%;
  text-align: center;
  font-size: 0.72rem;
  color: var(--crit);
  opacity: 0.85;
}
.voice-qa {
  flex-basis: 100%;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  max-height: 12rem;
  overflow-y: auto;
  padding: 0.15rem 0.15rem 0.35rem;
  margin-bottom: 0.15rem;
}
.voice-qa-msg {
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 0.4rem 0.55rem;
  background: var(--bg2);
}
.voice-qa-msg-user {
  background: transparent;
  border-style: dashed;
}
.voice-qa-msg-error {
  border-color: var(--crit);
}
.voice-qa-label {
  display: block;
  font-size: 0.6rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  opacity: 0.6;
  margin-bottom: 0.15rem;
}
.voice-qa-text {
  margin: 0;
  font-size: 0.8rem;
  white-space: pre-wrap;
}
.voice-qa-pending .voice-qa-text {
  opacity: 0.7;
  font-style: italic;
}
`;
