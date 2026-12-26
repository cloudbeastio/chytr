/**
 * "Goose" live call — browser-direct realtime speech-to-speech session manager
 * (wave 6 / P5). the operator, 2026-07-24: *"I want voice to voice, should be like a
 * phone call that is started. I click the button and we just start talking."*
 *
 * Framework-free on purpose: a plain class with a typed event callback, so the
 * React layer (`components/GooseCall.tsx`) owns rendering and this module owns
 * the protocol. No npm dependency — native `WebSocket`, `AudioContext`,
 * `getUserMedia` only.
 *
 * ============================================================================
 * PROVENANCE — ported from a WORKING implementation, not derived from docs
 * ============================================================================
 * A working Grok voice-to-voice assistant already exists in the reference web
 * client. Every wire-level detail below is ported from it rather than inferred:
 *
 *   VR:  = lib/voice-realtime.ts  (VoiceRealtimeSession)
 *   VAM: = components/voice/VoiceAgentModal.tsx
 *   CS:  = app/api/realtime/client-secret/route.ts
 *
 * Secondary in-repo reference (also live, same endpoint):
 * `supabase/functions/voice-pages/bodies.ts`. Where the fetched x.ai docs and
 * this working code disagreed, **the working code won** — each such case is
 * marked `WORKING-CODE` with a line citation. Assumptions that no working code
 * settles are marked `COMPAT-ASSUMED`.
 *
 * ============================================================================
 * TRANSPORT DECISION — WebSocket, not WebRTC (deviation from design doc §6.4)
 * ============================================================================
 * The design doc (`(internal design doc)`
 * §6.4 / §7-P5) concluded "browser-direct **WebRTC** with a server-minted
 * ephemeral token". This ships that decision's *security architecture* verbatim
 * — browser-direct, server-minted short-lived token, no relay, tools
 * round-tripped through the owner-authed Cockpit API — but over **WebSocket**.
 * Three reasons, in descending weight:
 *
 * 1. **WORKING-CODE (decisive).** the operator's live voice agent connects by browser
 *    WebSocket with the ephemeral secret as a **subprotocol**, not WebRTC —
 *    `VR:4` (`wss://api.x.ai/v1/realtime?model=grok-voice-think-fast-1.0`) and
 *    `VR:195-197` (`new WebSocket(URL, ["xai-client-secret." + clientSecret])`).
 *    There is no WebRTC path in that repo at all.
 * 2. **DOC-VERIFIED.** The speech-to-speech reference lists "WebSocket
 *    (Recommended for Browsers)" and states verbatim: *"Web browsers do not
 *    support WebSocket headers. Instead, pass an Ephemeral Token (prefixed with
 *    `xai-client-secret.`) in the WebSocket protocol."* The fetched docs
 *    surfaced **no** WebRTC offer/answer endpoint or SDP exchange to implement.
 * 3. **Simpler browser audio path** (the brief's tie-breaker): PCM16 frames over
 *    a socket need no ICE/STUN, no peer-connection lifecycle, and barge-in is a
 *    single `response.cancel` message rather than track-level interruption.
 *
 * The design doc's fallback trigger ("if the WebRTC path underdelivers… the
 * Supabase Edge Function relay") is untouched: this is still relay-free.
 *
 * ============================================================================
 * SECURITY
 * ============================================================================
 * - `XAI_API_KEY` never reaches the browser. The only credential here is the
 *   short-lived ephemeral token from `POST /cockpit/api/voice/session`
 *   (owner-authed via the Supabase cookie session).
 * - The model has **zero** direct mutation authority. Every tool call is
 *   executed by the CLIENT against existing owner-authed Cockpit paths
 *   (`record_verdict` → the deck's own `commitVerdict`, i.e. the same guarded
 *   `PATCH /cockpit/api/approvals/[id]` with the same 5s undo window). A stolen
 *   ephemeral token buys a voice session with no tool authority at all.
 * - `record_verdict` is further gated by the session instructions (explicit the operator
 *   utterances only) and by the handler (CURRENT top card only).
 */

import { GOOSE_CALL_TOOLS } from "@/lib/goose/toolsRegistry";

/** WORKING-CODE `VR:4` — exact endpoint + model, used verbatim. */
const REALTIME_WS_URL = "wss://api.x.ai/v1/realtime?model=grok-voice-think-fast-1.0";

/** Exported for UI/telemetry copy. Mirrors the model pinned in the URL above
 * and in `CS:278` (`session.model = "grok-voice-think-fast-1.0"`). */
export const GOOSE_CALL_MODEL = "grok-voice-think-fast-1.0";

/** WORKING-CODE `VR:5` — `PCM_SAMPLE_RATE = 24_000`. DOC-VERIFIED as an allowed
 * `audio.*.format.rate` and the documented default. */
const PCM_SAMPLE_RATE = 24_000;

/** WORKING-CODE `VR:6` — batch tool calls arriving in the same turn, then send
 * ONE `response.create`. */
const FUNCTION_TOOL_DEBOUNCE_MS = 50;

/** WORKING-CODE `VR:8` — hard cap on waiting for the session handshake. */
const SESSION_HANDSHAKE_TIMEOUT_MS = 15_000;

/** WORKING-CODE `VR:9-10` — xAI frequently delivers only ONE of the
 * session/conversation ids; after this delay, mirror the one that arrived into
 * the missing slot rather than hanging. */
const HANDSHAKE_PAIR_FALLBACK_MS = 2_500;

/** DOC-VERIFIED `session.turn_detection` fields (`server_vad`, `threshold`
 * 0.1–0.9, `silence_duration_ms`/`prefix_padding_ms` 0–10000). Values mirror
 * the tuned production values in `supabase/functions/voice-pages/bodies.ts`.
 * (The reference web client binds turn detection server-side at mint time via
 * `buildConsoleSession`, so it has no client-side values to copy.) */
const VAD_THRESHOLD = 0.52;
const VAD_SILENCE_MS = 1100;
const VAD_PREFIX_PADDING_MS = 350;

/** DOC-VERIFIED `session.voice`. "eve" is the voice `lib/voice.ts` already uses
 * for read-aloud TTS, so Goose sounds the same across both voice tiers. */
const GOOSE_VOICE = "eve";

/** WORKING-CODE `VR:725` — `bufferSize = 4096`. */
const MIC_BUFFER_SIZE = 4096;

/** Bounded auto-reconnect. DIVERGENCE: the working client has none (manual
 * restart only). Added because the brief requires the call to survive token
 * expiry — see `scheduleReconnect`. */
const RECONNECT_DELAY_MS = 800;
const MAX_RECONNECT_ATTEMPTS = 3;

/**
 * WORKING-CODE `VR:45-52` — the same status vocabulary the proven UI renders
 * (`VAM:724-737`). Richer than the brief's idle/connecting/live/error because
 * `handshaking` is a genuinely distinct, user-visible phase on this API.
 */
export type GooseCallState =
  | "idle"
  | "fetching_token"
  | "connecting"
  | "handshaking"
  | "live"
  | "stopping"
  | "error";

/** What the UI layer receives. One discriminated union so `GooseCall.tsx` can
 * switch exhaustively and this module never imports React. */
export type GooseCallEvent =
  | { type: "state"; state: GooseCallState; detail?: string }
  /** A completed user utterance (final transcript). */
  | { type: "user_transcript"; text: string }
  /** Streaming assistant text — accumulate for an in-progress bubble. */
  | { type: "assistant_delta"; delta: string }
  /** ONE committed assistant line per response (segments merged). */
  | { type: "assistant_transcript"; text: string }
  /** Drop the in-progress assistant bubble (barge-in, or segment committed). */
  | { type: "assistant_clear" }
  /** A tool call the model requested, after the client executed it. */
  | {
      type: "tool_call";
      name: string;
      args: Record<string, unknown>;
      result: GooseToolResult;
      effects?: unknown[];
    }
  /** Non-fatal error — surfaced inline; the call keeps running (`VAM:693`). */
  | { type: "error"; message: string };

/** Return shape every tool handler must produce. Serialized straight into the
 * `function_call_output` the model reads back, so keep it small and speakable. */
export type GooseToolResult = { ok: boolean; message: string; data?: unknown };

export {
  gooseToolResultFromRemote,
  type RealtimeFunctionCallOutput,
} from "@/lib/goose/realtimeFunctionCallOutput";
import { gooseToolResultFromRemote } from "@/lib/goose/realtimeFunctionCallOutput";

/**
 * The four client-side tool handlers, wired by `SwipeDeck.tsx` to the deck's
 * own existing functions. `GooseCall` never touches the approvals API itself.
 */
export interface GooseCallHandlers {
  /** → `commitVerdict(top, status, "voice", note)`. MUST return ok:false when
   * no card is on top. */
  recordVerdict(args: { status: "approved" | "rejected"; note?: string }): GooseToolResult;
  /** → the deck's `skip()`. */
  skipCard(): GooseToolResult;
  /** → the deck's `expand(top)`. */
  openDetail(): GooseToolResult;
  /** → the current card's grounding text, returned as the tool output so Goose
   * can re-read context on demand. */
  readCard(): Promise<GooseToolResult>;
  /**
   * Cockpit RPC / UI tools (T#######): owner-authed route, same enforcement as text chat.
   * When omitted, only deck_client tools run.
   */
  executeRemoteTool?: (
    name: string,
    args: Record<string, unknown>,
    meta: { callId: string },
  ) => Promise<GooseToolResult & { effects?: unknown[]; result?: Record<string, unknown> }>;
  /** Every lifecycle/transcript/tool event, for rendering + logging. */
  onEvent(event: GooseCallEvent): void;
}

/**
 * Session instructions — persona + the hard behavioral guardrail. Exported so
 * the build report can quote it verbatim and a future caller can reuse it
 * without drift (same discipline as `lib/deckChat.ts#DECK_CHAT_SYSTEM_PROMPT`).
 *
 * The `record_verdict` paragraph is the load-bearing one: it keeps the human
 * gate a human gate. Goose may explain and discuss freely, but may not propose
 * recording a decision — the operator has to say it.
 */
export const GOOSE_CALL_INSTRUCTIONS = `You are Goose, the operator's Cockpit copilot on his approval deck. You are briefed on the current card via context items in this conversation.

Explain, answer, and discuss the card — grounded ONLY in the context you have been given. If the context does not contain the answer, say so plainly; never invent a fact, name, number, or date.

You can record a decision ONLY when the operator explicitly says to approve or reject. Never propose recording one yourself, and never record one because it seems like the right call — that is the operator's decision, not yours.

Keep spoken answers concise — a few sentences. This is a phone call, not a document.`;

export { GOOSE_CALL_TOOLS };

type SessionTokenResponse = { ok?: boolean; token?: string; expires_at?: string; error?: string };

type PendingFunctionTool = { call_id: string; name: string; args: string };

type WindowWithWebkitAudio = Window &
  typeof globalThis & { webkitAudioContext?: typeof AudioContext };

// ---------------------------------------------------------------------------
// Wire helpers — ported verbatim from the working client
// ---------------------------------------------------------------------------

/** WORKING-CODE `VR:29-43` — server frames can arrive as string, ArrayBuffer,
 * or a typed-array view; decode all three rather than assuming string. */
function websocketMessageToText(data: unknown): string {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new TextDecoder("utf-8").decode(data);
  if (ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView;
    const buf =
      view.buffer instanceof ArrayBuffer
        ? view.buffer
        : new Uint8Array(view.buffer as ArrayBufferLike).slice().buffer;
    return new TextDecoder("utf-8").decode(
      buf.slice(view.byteOffset, view.byteOffset + view.byteLength),
    );
  }
  return "";
}

/** WORKING-CODE `VR:70-77`. */
function floatTo16BitPCM(float32: Float32Array): Int16Array {
  const out = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

/** WORKING-CODE `VR:79-96` — decimation to 24 kHz. Note this is applied against
 * the AudioContext's ACTUAL `sampleRate` readback, not the requested rate
 * (`VR:721`), because Safari/Firefox may ignore the constructor hint. */
function float32ToPcm16At24k(float32: Float32Array, inputSampleRate: number): Int16Array {
  if (inputSampleRate === PCM_SAMPLE_RATE) return floatTo16BitPCM(float32);
  const ratio = inputSampleRate / PCM_SAMPLE_RATE;
  const outLen = Math.max(1, Math.floor(float32.length / ratio));
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const srcIndex = Math.min(float32.length - 1, Math.floor(i * ratio));
    const s = Math.max(-1, Math.min(1, float32[srcIndex]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

/** WORKING-CODE `VR:111-118`. */
function int16ToBase64(int16: Int16Array): string {
  const u8 = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
  let binary = "";
  for (let i = 0; i < u8.length; i++) binary += String.fromCharCode(u8[i]);
  return btoa(binary);
}

/** WORKING-CODE `VR:120-132`. */
function base64Pcm16ToFloat32(b64: string): Float32Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  // Int16Array over the buffer requires an even byte length; drop a stray byte.
  const usable = bytes.byteLength - (bytes.byteLength % 2);
  if (usable <= 0) return new Float32Array(0);
  const int16 = new Int16Array(bytes.buffer, 0, usable / 2);
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 32768;
  return float32;
}

/**
 * WORKING-CODE `VR:98-109` — one realtime turn can emit several
 * `output_audio_transcript.done` events (tool + speech). Merge into a single
 * line; when several full paraphrases remain, keep the longest.
 */
function mergeAssistantTranscriptSegments(segments: string[]): string {
  const unique = [...new Set(segments.map((s) => s.trim()).filter(Boolean))];
  if (unique.length === 0) return "";
  if (unique.length === 1) return unique[0];
  return unique.reduce((a, b) => (a.length >= b.length ? a : b));
}

function idFromBlob(blob: unknown, extraKey?: string): string | null {
  if (!blob || typeof blob !== "object") return null;
  const o = blob as Record<string, unknown>;
  if (typeof o.id === "string" && o.id.length > 0) return o.id;
  if (extraKey && typeof o[extraKey] === "string" && (o[extraKey] as string).length > 0) {
    return o[extraKey] as string;
  }
  return null;
}

/**
 * One live Goose call. Construct once per mount, `start()` on the call button,
 * `stop()` on hang-up. Safe to `start()` again after `stop()` or after an error.
 */
/**
 * Optional per-call overrides (T#######, Goose chat anywhere). Additive: with
 * no options the deck call is unchanged (`GOOSE_CALL_INSTRUCTIONS`,
 * `GOOSE_CALL_TOOLS`, `GOOSE_VOICE`). `GooseTalk` passes `tools: []` so a
 * read-only call carries no verdict tool at all.
 */
export interface GooseCallOptions {
  /** Replaces `GOOSE_CALL_INSTRUCTIONS` in `session.update`. */
  instructions?: string;
  /** Replaces `GOOSE_CALL_TOOLS`. `[]` = no tools; any tool call is refused. */
  tools?: readonly unknown[];
  /** Replaces the default voice. Blank falls back to the default. */
  voice?: string;
  /** Replaces the bracketed line put in front of each context briefing. */
  contextPreamble?: string;
}

const DEFAULT_CONTEXT_PREAMBLE =
  "[CARD BRIEFING — this is the card currently in front of the operator. Do not read it aloud unless asked; use it to answer his questions.]";

export class GooseCall {
  private handlers: GooseCallHandlers;
  private options: GooseCallOptions;
  private ws: WebSocket | null = null;
  private state: GooseCallState = "idle";

  // --- audio (ONE context for mic + playback, WORKING-CODE VR:718) ---
  private mediaStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private nextPlayTime = 0;
  /** DIVERGENCE from VR — see `interruptPlayback()`. */
  private playSources: AudioBufferSourceNode[] = [];
  private muted = false;

  // --- transcript bookkeeping (WORKING-CODE VR:165-171) ---
  private assistantTextBuffer = "";
  private assistantTranscriptSegments: string[] = [];
  private committedAssistantTranscriptKeys = new Set<string>();

  // --- tool bookkeeping (WORKING-CODE VR:166-167) ---
  private pendingFunctionTools: PendingFunctionTool[] = [];
  private functionToolFlushTimer: ReturnType<typeof setTimeout> | null = null;

  // --- handshake (WORKING-CODE VR:172-179) ---
  private xaiSessionId: string | null = null;
  private xaiConversationId: string | null = null;
  private handshakeResolve: (() => void) | null = null;
  private handshakeReject: ((e: Error) => void) | null = null;
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  private handshakePairFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private handshakeSettled = false;

  // --- lifecycle ---
  /** Bumped on every start()/stop() so a late async callback from a previous
   * call detects it is stale and does nothing. */
  private generation = 0;
  /** WORKING-CODE `VAM:40-41` — guards double-click → two sockets + two
   * AudioContexts = two overlapping Goose voices. */
  private startInFlight = false;
  private stopping = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** Replayed after an auto-reconnect so a dropped socket never leaves Goose
   * un-briefed on the card in front of the operator. */
  private lastGrounding: string | null = null;

  constructor(handlers: GooseCallHandlers, options: GooseCallOptions = {}) {
    this.handlers = handlers;
    this.options = options;
  }

  getState(): GooseCallState {
    return this.state;
  }

  /** True whenever a call is up or coming up (used to disable the call button). */
  isBusy(): boolean {
    return (
      this.state === "fetching_token" ||
      this.state === "connecting" ||
      this.state === "handshaking" ||
      this.state === "live" ||
      this.state === "stopping"
    );
  }

  private emit(event: GooseCallEvent): void {
    try {
      this.handlers.onEvent(event);
    } catch {
      // A throwing UI handler must never break the audio pipeline.
    }
  }

  private setState(state: GooseCallState, detail?: string): void {
    this.state = state;
    this.emit({ type: "state", state, detail });
  }

  private fail(message: string): void {
    this.emit({ type: "error", message });
  }

  // ------------------------------------------------------------------
  // Lifecycle
  // ------------------------------------------------------------------

  /**
   * Start the call. Ordering is load-bearing and mirrors `VR:185-296` /
   * `VAM:578-715`:
   *   token → socket open → **handshake** → session.update → grounding replay
   *   → mic pipeline → live.
   * Mic audio must NOT be sent before the handshake and the context replay
   * (`VR` gotcha h) or the model races into answering with no context.
   *
   * Never throws — failures land in `state: "error"`, from which `start()` may
   * simply be called again (`VAM:1168` treats `error` as a restartable state).
   */
  async start(): Promise<void> {
    if (this.startInFlight || this.isBusy()) return;
    this.startInFlight = true;
    this.stopping = false;
    this.reconnectAttempts = 0;
    const gen = ++this.generation;

    try {
      // Create + resume the AudioContext INSIDE the user gesture, before any
      // await. DIVERGENCE from VR:718 (which builds it after ~4 awaits and
      // never calls resume()): the working code relies on Chrome's sticky
      // page activation, which Safari does not give you. Doing it here is the
      // safer port explicitly recommended by the review of that code.
      this.ensureAudioContext();
      void this.audioContext?.resume().catch(() => {});

      this.setState("fetching_token");
      const token = await this.mintToken();
      if (gen !== this.generation) return;

      await this.openSocketAndHandshake(token);
      if (gen !== this.generation) return;

      // Session config, then the card briefing, then the mic.
      this.sendSessionUpdate();
      if (this.lastGrounding) this.sendContextItem(this.lastGrounding);
      await this.startMicPipeline();
      if (gen !== this.generation) return;

      this.setState("live");
    } catch (e) {
      if (gen !== this.generation) return;
      const message = e instanceof Error ? e.message : String(e);
      this.teardown();
      this.setState("error", message);
      this.fail(message);
    } finally {
      this.startInFlight = false;
    }
  }

  /** Hang up. Teardown order is ported from `VR:759-817` — the socket closes
   * LAST so no in-flight `onaudioprocess` can fire against a dead socket. */
  stop(): void {
    if (this.state === "idle") return;
    this.stopping = true;
    this.generation++;
    this.setState("stopping");
    this.teardown();
    this.setState("idle");
  }

  /**
   * Mute/unmute the mic without dropping the call.
   * DIVERGENCE: the working client has no mute at all (`VAM` §5 — purely
   * continuous VAD). Implemented the way that review recommended: flip the
   * track's `enabled` AND early-return in `onaudioprocess`, so no frames are
   * generated and none are sent.
   */
  setMuted(muted: boolean): void {
    this.muted = muted;
    const tracks = this.mediaStream?.getAudioTracks() ?? [];
    for (const t of tracks) t.enabled = !muted;
  }

  isMuted(): boolean {
    return this.muted;
  }

  // ------------------------------------------------------------------
  // Token
  // ------------------------------------------------------------------

  /**
   * Mint via the owner-authed Cockpit route (never xAI directly — the real key
   * lives only in the Vercel server env). Route contract:
   * `{ok:true, token, expires_at} | {ok:false, error}` — see
   * `app/cockpit/api/voice/session/route.ts` + `lib/voice.ts`.
   *
   * The 15s abort mirrors `VR:833-835` (`FETCH_TIMEOUT_MS`), so a hung mint
   * surfaces as a real error instead of a permanently "Getting token…" button.
   */
  private async mintToken(): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch("/cockpit/api/voice/session", {
        method: "POST",
        credentials: "same-origin",
        signal: controller.signal,
      });
      let body: SessionTokenResponse;
      try {
        body = (await res.json()) as SessionTokenResponse;
      } catch {
        throw new Error(`voice session mint returned a non-JSON response (HTTP ${res.status})`);
      }
      if (!res.ok) throw new Error(body?.error || `voice session mint failed (HTTP ${res.status})`);
      if (!body.ok || !body.token) {
        throw new Error(body?.error || "voice session mint returned no token");
      }
      return body.token;
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") {
        throw new Error("voice session mint timed out");
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  // ------------------------------------------------------------------
  // Socket + handshake
  // ------------------------------------------------------------------

  /**
   * Open the socket and block until the session handshake completes.
   * Ported from `VR:185-296`.
   */
  private async openSocketAndHandshake(token: string): Promise<void> {
    const gen = this.generation;
    this.resetHandshakeState();
    this.assistantTextBuffer = "";
    this.assistantTranscriptSegments = [];
    this.committedAssistantTranscriptKeys.clear();
    this.setState("connecting");

    // WORKING-CODE VR:195-197 — ephemeral secret as WebSocket SUBPROTOCOL.
    const ws = new WebSocket(REALTIME_WS_URL, [`xai-client-secret.${token}`]);
    this.ws = ws;

    const handshakePromise = new Promise<void>((resolve, reject) => {
      this.handshakeResolve = resolve;
      this.handshakeReject = reject;
    });
    this.handshakeTimer = setTimeout(() => {
      this.failHandshake(
        new Error("Voice session handshake timed out (no session + conversation ids from xAI)"),
      );
    }, SESSION_HANDSHAKE_TIMEOUT_MS);

    ws.addEventListener("message", (ev) => {
      if (gen !== this.generation) return;
      const raw = websocketMessageToText(ev.data);
      if (!raw) return;
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return;
      }
      this.dispatchServerMessage(payload);
    });

    ws.addEventListener("close", () => {
      if (gen !== this.generation) return;
      this.failHandshake(new Error("disconnected before session ready"));
      this.ws = null;
      if (this.stopping) return;
      // DIVERGENCE from VR:242-245, which emits `idle` on close but leaves the
      // session object (and its live AudioContext + mic tracks) leaked — an
      // explicit gotcha in the review of that code. Here a drop tears the audio
      // down and then attempts a bounded reconnect.
      this.teardownAudio();
      this.scheduleReconnect();
    });

    // Wait for `open` (or a connection error).
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error("WebSocket connection failed")), {
        once: true,
      });
    }).catch((e) => {
      this.clearHandshakeTimers();
      this.handshakeResolve = null;
      this.handshakeReject = null;
      this.ws = null;
      throw e instanceof Error ? e : new Error(String(e));
    });

    this.setState("handshaking", "Waiting for voice session…");

    try {
      await handshakePromise;
    } catch (e) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      this.ws = null;
      this.clearHandshakeTimers();
      this.handshakeResolve = null;
      this.handshakeReject = null;
      throw e instanceof Error ? e : new Error(String(e));
    }
    this.clearHandshakeTimers();
    this.handshakeResolve = null;
    this.handshakeReject = null;
  }

  private resetHandshakeState(): void {
    this.xaiSessionId = null;
    this.xaiConversationId = null;
    this.handshakeSettled = false;
    if (this.handshakePairFallbackTimer) {
      clearTimeout(this.handshakePairFallbackTimer);
      this.handshakePairFallbackTimer = null;
    }
  }

  private clearHandshakeTimers(): void {
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
    if (this.handshakePairFallbackTimer) {
      clearTimeout(this.handshakePairFallbackTimer);
      this.handshakePairFallbackTimer = null;
    }
  }

  /** WORKING-CODE `VR:346-371` — when xAI sends only one of the two ids (common),
   * mirror it into the missing slot after a short wait instead of hanging until
   * the 15s timeout. */
  private scheduleHandshakePairFallback(): void {
    if (this.handshakeSettled || this.handshakePairFallbackTimer) return;
    const sid = this.xaiSessionId;
    const cid = this.xaiConversationId;
    if (sid && cid) return;
    if (!sid && !cid) return;
    this.handshakePairFallbackTimer = setTimeout(() => {
      this.handshakePairFallbackTimer = null;
      if (this.handshakeSettled) return;
      if (this.xaiSessionId && !this.xaiConversationId) {
        this.xaiConversationId = this.xaiSessionId;
      } else if (this.xaiConversationId && !this.xaiSessionId) {
        this.xaiSessionId = this.xaiConversationId;
      }
      this.tryCompleteHandshake();
    }, HANDSHAKE_PAIR_FALLBACK_MS);
  }

  private failHandshake(err: Error): void {
    if (this.handshakeSettled) return;
    this.handshakeSettled = true;
    this.clearHandshakeTimers();
    const reject = this.handshakeReject;
    this.handshakeReject = null;
    this.handshakeResolve = null;
    reject?.(err);
  }

  private tryCompleteHandshake(): void {
    if (this.handshakeSettled) return;
    if (!this.xaiSessionId || !this.xaiConversationId || !this.handshakeResolve) return;
    this.handshakeSettled = true;
    this.clearHandshakeTimers();
    const resolve = this.handshakeResolve;
    this.handshakeResolve = null;
    this.handshakeReject = null;
    resolve();
  }

  /**
   * Token renewal: the ephemeral token authorizes the **handshake**, not each
   * frame — the ephemeral-tokens doc documents no refresh mechanism, and the
   * working client never renews one mid-call (`VR` has no renewal path at all).
   * So the TTL bounds how long you have to *connect*, not how long a call runs.
   * COMPAT-ASSUMED.
   *
   * DIVERGENCE (the working client has no reconnect — a drop just returns the
   * user to the Start button): this mints a FRESH token and re-establishes the
   * session, re-injecting the last card briefing, so a transient drop or an
   * unexpected expiry recovers on its own. Pre-drop conversation history is
   * lost; the UI is told, rather than pretending nothing happened.
   */
  private scheduleReconnect(): void {
    if (this.stopping) return;
    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      this.teardown();
      this.setState("error", "call dropped — reconnect failed");
      return;
    }
    this.reconnectAttempts++;
    const attempt = this.reconnectAttempts;
    this.setState("connecting", `reconnecting (${attempt}/${MAX_RECONNECT_ATTEMPTS})`);
    this.fail(`connection dropped — reconnecting (${attempt}/${MAX_RECONNECT_ATTEMPTS})`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.stopping) return;
      const gen = this.generation;
      void (async () => {
        try {
          const token = await this.mintToken();
          if (gen !== this.generation || this.stopping) return;
          await this.openSocketAndHandshake(token);
          if (gen !== this.generation || this.stopping) return;
          this.sendSessionUpdate();
          if (this.lastGrounding) this.sendContextItem(this.lastGrounding);
          await this.startMicPipeline();
          if (gen !== this.generation || this.stopping) return;
          this.reconnectAttempts = 0;
          this.setState("live");
        } catch {
          if (gen !== this.generation || this.stopping) return;
          this.scheduleReconnect();
        }
      })();
    }, RECONNECT_DELAY_MS * attempt);
  }

  private send(payload: Record<string, unknown>): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * DOC-VERIFIED `session.update` — `voice`, `instructions`, `tools`,
   * `turn_detection.{type,threshold,silence_duration_ms,prefix_padding_ms}`,
   * `audio.{input,output}.format.{type,rate}`. Sent over the socket rather than
   * bound at mint time (see `lib/voice.ts` header for that deliberate
   * difference from `CS:269-278`); the same over-the-socket shape is proven in
   * this repo at `supabase/functions/voice-pages/bodies.ts:408-425`.
   *
   * `turn_detection.type: "server_vad"` is what makes this a phone call rather
   * than push-to-talk: the server owns turn boundaries and barge-in, so the
   * client never sends `input_audio_buffer.commit`.
   */
  private sendSessionUpdate(): void {
    this.send({
      type: "session.update",
      session: {
        voice: this.options.voice?.trim() || GOOSE_VOICE,
        instructions: this.options.instructions ?? GOOSE_CALL_INSTRUCTIONS,
        turn_detection: {
          type: "server_vad",
          threshold: VAD_THRESHOLD,
          silence_duration_ms: VAD_SILENCE_MS,
          prefix_padding_ms: VAD_PREFIX_PADDING_MS,
        },
        audio: {
          input: { format: { type: "audio/pcm", rate: PCM_SAMPLE_RATE } },
          output: { format: { type: "audio/pcm", rate: PCM_SAMPLE_RATE } },
        },
        tools: this.options.tools ?? GOOSE_CALL_TOOLS,
      },
    });
  }

  /**
   * Inject the current card's briefing as a conversation context item, so Goose
   * is **already briefed** on whatever is in front of the operator — including when the
   * top card changes mid-call.
   *
   * WORKING-CODE `VR:299-323` (`replayConversationHistory`) — the item shape
   * `{type:"message", role:"user", content:[{type:"input_text", text}]}` is
   * exactly what the proven client sends to seed context. (This was
   * COMPAT-ASSUMED from the OpenAI-Realtime surface before that code was
   * available; it is now confirmed.)
   *
   * Deliberately does NOT follow with `response.create`: per the docs and that
   * working replay path, `conversation.item.create` alone does not start a
   * turn. The briefing must land silently — Goose should *know* about the new
   * card, not start narrating it unprompted.
   */
  private sendContextItem(text: string): void {
    this.send({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [
          {
            type: "input_text",
            text: `${this.options.contextPreamble ?? DEFAULT_CONTEXT_PREAMBLE}\n\n${text}`,
          },
        ],
      },
    });
  }

  /**
   * Public entry for the UI: brief Goose on a card. Safe to call before the
   * call starts (stored and replayed at connect) and on every top-card change
   * while live.
   */
  injectContext(grounding: string): void {
    const text = grounding.trim();
    if (!text) return;
    this.lastGrounding = text;
    if (this.state === "live") this.sendContextItem(text);
  }

  // ------------------------------------------------------------------
  // Inbound events — ported from VR:406-586
  // ------------------------------------------------------------------

  private dispatchServerMessage(msg: Record<string, unknown>): void {
    const type = typeof msg.type === "string" ? msg.type : "";
    if (!type) return;

    // ---- handshake id harvesting (VR:413-479) ----
    if (type === "session.created" || type === "session.updated") {
      const sid = idFromBlob(msg.session, "session_id");
      if (sid) this.xaiSessionId = sid;
      const sess = msg.session;
      if (sess && typeof sess === "object") {
        const nestedCid = idFromBlob((sess as Record<string, unknown>).conversation);
        if (nestedCid) this.xaiConversationId = nestedCid;
      }
      const topCid = idFromBlob(msg.conversation);
      if (topCid) this.xaiConversationId = topCid;
      if (!this.xaiSessionId && typeof msg.event_id === "string" && msg.event_id) {
        this.xaiSessionId = `evt:${msg.event_id}`;
      }
      this.scheduleHandshakePairFallback();
      this.tryCompleteHandshake();
    }

    if (type === "conversation.created") {
      let cid = idFromBlob(msg.conversation);
      if (!cid && typeof msg.event_id === "string" && msg.event_id) cid = `evt:${msg.event_id}`;
      if (cid) this.xaiConversationId = cid;
      this.scheduleHandshakePairFallback();
      this.tryCompleteHandshake();
    }

    if (type === "response.created") {
      // VR:452-461 — belt-and-braces: commit any leftover segments in case the
      // previous turn's `response.done` never arrived.
      if (this.assistantTranscriptSegments.length > 0) {
        const merged = mergeAssistantTranscriptSegments(this.assistantTranscriptSegments);
        this.assistantTranscriptSegments = [];
        if (merged) this.emit({ type: "assistant_transcript", text: merged });
      }
      const cid = typeof msg.conversation_id === "string" ? msg.conversation_id : "";
      if (cid) this.xaiConversationId = cid;
      const sid = idFromBlob(msg.response, "session_id");
      if (sid) this.xaiSessionId = sid;
      this.scheduleHandshakePairFallback();
      this.tryCompleteHandshake();
      return;
    }

    // ---- error (VR:481-494) ----
    if (type === "error") {
      const err = msg as { error?: { message?: string }; message?: string };
      const m =
        err.error?.message ??
        (typeof err.message === "string" ? err.message : null) ??
        JSON.stringify(msg).slice(0, 300);
      // Before the handshake settles an error frame is fatal; after, it is
      // transient and the call keeps running (VAM:693).
      if (!this.handshakeSettled) this.failHandshake(new Error(m));
      this.fail(m);
      return;
    }

    // ---- barge-in (VR:497-500) ----
    if (type === "input_audio_buffer.speech_started") {
      this.interruptPlayback();
      return;
    }

    // ---- function calling (VR:502-515) ----
    if (type === "response.function_call_arguments.done") {
      const callId = (msg as { call_id?: string }).call_id;
      const fnName = (msg as { name?: string }).name;
      const fnArgs = (msg as { arguments?: string }).arguments ?? "{}";
      if (callId && fnName) {
        this.pendingFunctionTools.push({ call_id: callId, name: fnName, args: fnArgs });
        this.scheduleFunctionToolFlush();
      }
      return;
    }

    // ---- user transcript (VR:517-521) ----
    if (type === "conversation.item.input_audio_transcription.completed") {
      const t = (msg as { transcript?: string }).transcript;
      if (t && t.trim()) this.emit({ type: "user_transcript", text: t.trim() });
      return;
    }

    // ---- assistant transcript (VR:523-560) ----
    if (type === "response.output_audio_transcript.delta") {
      const d = typeof msg.delta === "string" ? msg.delta : "";
      if (d) {
        this.assistantTextBuffer += d;
        this.emit({ type: "assistant_delta", delta: d });
      }
      return;
    }

    if (type === "response.output_audio_transcript.done") {
      // VR:530-551 — xAI emits this MULTIPLE times per response (tool + speech).
      // Committing here would double-print, so segments are buffered and
      // deduped by an item-scoped key, then merged at `response.done`.
      const responseId = (msg as { response_id?: string }).response_id ?? "";
      const itemId = (msg as { item_id?: string }).item_id;
      const contentIndex = (msg as { content_index?: number }).content_index ?? 0;
      const eventId = (msg as { event_id?: string }).event_id;
      const dedupeKey =
        itemId != null && itemId !== ""
          ? `${responseId}:${itemId}:${contentIndex}`
          : eventId != null && eventId !== ""
            ? `evt:${eventId}`
            : null;
      if (dedupeKey != null && this.committedAssistantTranscriptKeys.has(dedupeKey)) {
        this.assistantTextBuffer = "";
        return;
      }
      if (dedupeKey != null) this.committedAssistantTranscriptKeys.add(dedupeKey);

      const text = this.assistantTextBuffer.trim();
      this.assistantTextBuffer = "";
      if (text) this.assistantTranscriptSegments.push(text);
      this.emit({ type: "assistant_clear" });
      return;
    }

    // ---- assistant audio (VR:562-569) ----
    if (type === "response.output_audio.delta") {
      // WORKING-CODE reads `msg.delta`; the doc names the field `audio`. Accept
      // both — a wrong guess here is silence, the worst possible failure mode.
      const delta =
        typeof msg.delta === "string"
          ? msg.delta
          : typeof msg.audio === "string"
            ? (msg.audio as string)
            : "";
      if (delta) this.enqueuePlayback(delta);
      return;
    }

    // ---- turn end (VR:571-581) ----
    if (type === "response.done") {
      const merged = mergeAssistantTranscriptSegments(this.assistantTranscriptSegments);
      this.assistantTranscriptSegments = [];
      this.committedAssistantTranscriptKeys.clear();
      if (merged) this.emit({ type: "assistant_transcript", text: merged });
      return;
    }
  }

  /**
   * Barge-in. WORKING-CODE `VR:588-603`: send `response.cancel`, reset the play
   * cursor, drop the in-flight transcript buffers, tell the UI to clear the
   * in-progress bubble (an interrupted turn leaves no transcript trace).
   *
   * DIVERGENCE — the working client only resets `nextPlayTime` and therefore
   * cannot stop `AudioBufferSourceNode`s already scheduled in the future, so
   * previously-queued speech keeps playing over the interruption (an
   * acknowledged gotcha in that code). Here the sources are tracked and
   * `.stop()`ed, which is what makes talking over Goose actually cut him off.
   * This matches `supabase/functions/voice-pages/bodies.ts:300-306`.
   */
  private interruptPlayback(): void {
    this.send({ type: "response.cancel" });
    for (const s of this.playSources) {
      try {
        s.stop(0);
      } catch {
        /* already stopped */
      }
    }
    this.playSources = [];
    if (this.audioContext) this.nextPlayTime = this.audioContext.currentTime;
    this.assistantTextBuffer = "";
    this.assistantTranscriptSegments = [];
    this.emit({ type: "assistant_clear" });
  }

  // ------------------------------------------------------------------
  // Tool calls
  // ------------------------------------------------------------------

  /** WORKING-CODE `VR:605-612`. */
  private scheduleFunctionToolFlush(): void {
    if (this.functionToolFlushTimer) clearTimeout(this.functionToolFlushTimer);
    this.functionToolFlushTimer = setTimeout(() => {
      void this.flushFunctionTools();
    }, FUNCTION_TOOL_DEBOUNCE_MS);
  }

  /**
   * Execute every buffered tool call, send ALL `function_call_output` items,
   * then exactly ONE `response.create`. Ported from `VR:614-680` — the docs say
   * the same ("All function outputs must be sent before emitting
   * response.create"), and one `response.create` per call would make the model
   * speak twice on a parallel-tool turn.
   *
   * DIVERGENCE: the working client POSTs each call to a server route
   * (`/api/realtime/tool`). Ours executes CLIENT-SIDE against the deck's own
   * in-memory handlers, because every Goose tool maps to a UI action the deck
   * already owns (`commitVerdict`/`skip`/`expand`) — which keeps the 5s undo
   * window, the optimistic queue, and `input_mode:"voice"` provenance intact.
   * The one that mutates still lands on the same owner-authed
   * `PATCH /cockpit/api/approvals/[id]`.
   */
  private async flushFunctionTools(): Promise<void> {
    this.functionToolFlushTimer = null;
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      this.pendingFunctionTools = [];
      return;
    }
    const batch = this.pendingFunctionTools.splice(0);
    if (batch.length === 0) return;

    for (const call of batch) {
      let args: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(call.args || "{}");
        if (parsed && typeof parsed === "object") args = parsed as Record<string, unknown>;
      } catch {
        args = {};
      }

      let result: GooseToolResult;
      let effects: unknown[] | undefined;
      try {
        const ran = await this.runTool(call.name, args, call.call_id);
        result = ran.result;
        effects = ran.effects;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        result = { ok: false, message };
        this.fail(message);
      }
      this.emit({ type: "tool_call", name: call.name, args, result, effects });

      this.send({
        type: "conversation.item.create",
        item: {
          type: "function_call_output",
          call_id: call.call_id,
          output: JSON.stringify(result),
        },
      });
    }

    this.send({ type: "response.create" });

    if (this.pendingFunctionTools.length > 0) this.scheduleFunctionToolFlush();
  }

  private async runTool(
    name: string,
    args: Record<string, unknown>,
    callId: string,
  ): Promise<{ result: GooseToolResult; effects?: unknown[] }> {
    // A call started with its own tool list never runs a tool that is not on that list.
    const allowed = this.options.tools;
    if (
      allowed &&
      !allowed.some(
        (t) => typeof t === "object" && t !== null && (t as { name?: unknown }).name === name,
      )
    ) {
      return { result: { ok: false, message: "This call is read-only." } };
    }
    switch (name) {
      case "record_verdict": {
        const status = args.status;
        if (status !== "approved" && status !== "rejected") {
          return { result: { ok: false, message: "status must be 'approved' or 'rejected'" } };
        }
        const note = typeof args.note === "string" && args.note.trim() ? args.note.trim() : undefined;
        return { result: this.handlers.recordVerdict({ status, note }) };
      }
      case "skip_card":
        return { result: this.handlers.skipCard() };
      case "open_detail":
        return { result: this.handlers.openDetail() };
      case "read_card":
        return { result: await this.handlers.readCard() };
      default:
        if (this.handlers.executeRemoteTool) {
          const remote = await this.handlers.executeRemoteTool(name, args, { callId });
          return {
            result: gooseToolResultFromRemote(remote),
            effects: remote.effects,
          };
        }
        return { result: { ok: false, message: `unknown tool: ${name}` } };
    }
  }

  // ------------------------------------------------------------------
  // Audio
  // ------------------------------------------------------------------

  /** ONE AudioContext for capture AND playback, at the wire rate
   * (WORKING-CODE `VR:718`). The requested rate is a hint only — the actual
   * `sampleRate` is read back before resampling (`VR:721`). */
  private ensureAudioContext(): AudioContext {
    if (this.audioContext && this.audioContext.state !== "closed") return this.audioContext;
    const w = window as WindowWithWebkitAudio;
    const Ctor = w.AudioContext || w.webkitAudioContext;
    if (!Ctor) throw new Error("Web Audio is not available in this browser");
    this.audioContext = new Ctor({ sampleRate: PCM_SAMPLE_RATE });
    this.nextPlayTime = 0;
    return this.audioContext;
  }

  /** WORKING-CODE `VR:701-757`. */
  private async startMicPipeline(): Promise<void> {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      throw new Error("microphone is not available in this browser");
    }
    const gen = this.generation;
    let stream: MediaStream;
    try {
      // VR:704-710 — echoCancellation is load-bearing, not cosmetic: assistant
      // audio plays out the same device the mic is on, so without it server VAD
      // barges in on Goose's own voice.
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
    } catch (e) {
      throw new Error(e instanceof Error ? e.message : "Microphone permission denied");
    }
    if (gen !== this.generation) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.mediaStream = stream;
    if (this.muted) for (const t of stream.getAudioTracks()) t.enabled = false;

    const ctx = this.ensureAudioContext();
    if (ctx.state === "suspended") await ctx.resume().catch(() => {});
    const inputRate = ctx.sampleRate; // VR:721 — readback, never assume 24k.

    const source = ctx.createMediaStreamSource(stream);
    this.sourceNode = source;
    const processor = ctx.createScriptProcessor(MIC_BUFFER_SIZE, 1, 1);
    this.processor = processor;

    processor.onaudioprocess = (ev) => {
      if (this.muted) return;
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const input = ev.inputBuffer.getChannelData(0);
      const copy = new Float32Array(input.length);
      copy.set(input);
      const pcm16 = float32ToPcm16At24k(copy, inputRate);
      try {
        // DOC-VERIFIED + WORKING-CODE VR:741-746 — base64 PCM16 at the session
        // rate. No `input_audio_buffer.commit`: that is manual-mode only, and
        // server VAD owns turn boundaries.
        ws.send(JSON.stringify({ type: "input_audio_buffer.append", audio: int16ToBase64(pcm16) }));
      } catch {
        /* ignore send errors during teardown */
      }
    };

    // VR:752-756 — a ScriptProcessorNode only fires `onaudioprocess` while
    // connected to the destination graph; a zero-gain node satisfies that
    // without echoing the mic to the speakers.
    const mute = ctx.createGain();
    mute.gain.value = 0;
    source.connect(processor);
    processor.connect(mute);
    mute.connect(ctx.destination);
  }

  /** WORKING-CODE `VR:682-699` — schedule each delta on a moving cursor so
   * speech is gapless ("Do not wait for the full response"). Sources are also
   * tracked so barge-in can stop them (see `interruptPlayback`). */
  private enqueuePlayback(base64Pcm: string): void {
    const ctx = this.audioContext;
    if (!ctx || ctx.state === "closed") return;
    let float32: Float32Array;
    try {
      float32 = base64Pcm16ToFloat32(base64Pcm);
    } catch {
      return; // one corrupt frame must never kill the call
    }
    if (float32.length === 0) return;

    const buffer = ctx.createBuffer(1, float32.length, PCM_SAMPLE_RATE);
    buffer.getChannelData(0).set(float32);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);

    const startAt = Math.max(this.nextPlayTime, ctx.currentTime);
    src.start(startAt);
    this.nextPlayTime = startAt + buffer.duration;
    this.playSources.push(src);
    src.onended = () => {
      const ix = this.playSources.indexOf(src);
      if (ix >= 0) this.playSources.splice(ix, 1);
    };
  }

  // ------------------------------------------------------------------
  // Teardown
  // ------------------------------------------------------------------

  /** Audio-only teardown (used on a drop, before a reconnect attempt). */
  private teardownAudio(): void {
    for (const s of this.playSources) {
      try {
        s.stop(0);
      } catch {
        /* ignore */
      }
    }
    this.playSources = [];
    if (this.processor) {
      try {
        this.processor.disconnect();
      } catch {
        /* ignore */
      }
      this.processor.onaudioprocess = null;
      this.processor = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        /* ignore */
      }
      this.sourceNode = null;
    }
    if (this.mediaStream) {
      for (const t of this.mediaStream.getTracks()) t.stop();
      this.mediaStream = null;
    }
    if (this.audioContext) {
      void this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }
    this.nextPlayTime = 0;
  }

  /** Full teardown. Order ported from `VR:759-817` — audio graph first, mic
   * tracks, context, THEN the socket, so no in-flight `onaudioprocess` fires
   * against a dead socket. */
  private teardown(): void {
    this.clearHandshakeTimers();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.functionToolFlushTimer) {
      clearTimeout(this.functionToolFlushTimer);
      this.functionToolFlushTimer = null;
    }
    this.pendingFunctionTools = [];
    this.committedAssistantTranscriptKeys.clear();
    this.assistantTranscriptSegments = [];
    this.assistantTextBuffer = "";
    this.handshakeResolve = null;
    this.handshakeReject = null;
    this.handshakeSettled = false;

    this.teardownAudio();

    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        /* ignore */
      }
      this.ws = null;
    }
    this.muted = false;
  }
}
