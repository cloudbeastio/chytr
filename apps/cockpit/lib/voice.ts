/**
 * Server-side Grok/xAI voice helpers for "Goose" — the swipe deck's P4-voice
 * drive mode (turn-based push-to-talk + read-aloud) plus the P5 ephemeral-token
 * mint foundation. See design doc
 * `(internal design doc)` §6.4
 * ("Voice — Goose") and §7 (P4-voice / P5 phase plan). ALL voice APIs are
 * xAI/Grok (the operator's decision, 2026-07-24) — never OpenAI/ElevenLabs/etc.
 *
 * Turn-based only (REVIEW-FIX #1 in the design doc): no persistent streaming
 * socket lives in this module or its callers — each of the three functions
 * below is one discrete request/response round-trip, safe on Vercel's
 * serverless Next.js route handlers.
 *
 * ---- Endpoint verification (this drone, 2026-07-24) ----
 *
 * `mintVoiceSessionToken` — POST /v1/realtime/client_secrets — DOC-VERIFIED via
 * WebFetch against https://docs.x.ai/developers/model-capabilities/audio/ephemeral-tokens
 * (method, path, exact body `{ expires_after: { seconds } }`, Bearer auth) AND
 * already live in this repo at `supabase/functions/voice-token/index.ts`, which
 * calls the identical endpoint with the identical body. This module mirrors
 * that exact call server-side for the Cockpit Next.js app (the design doc's
 * "server-minted ephemeral token" decision, §6.4, wants the mint to happen from
 * an owner-authed Cockpit route, not a cross-service call to the edge function).
 *
 * **VERIFY-BEFORE-P5 — RESOLVED (wave 6 / P5, 2026-07-25).** The response shape
 * was previously unpinned by the docs and handled by a defensive guess. It is
 * now confirmed against a **working production implementation** of this exact
 * xAI endpoint: the reference web client's `app/api/realtime/client-secret/route.ts:308-325`
 * parses the body as `{ value: string, expires_at: number }` — the secret is a
 * **top-level `value`** (there is no `client_secret` wrapper), and `expires_at`
 * is a Unix timestamp in **seconds**. `extractEphemeralToken` /
 * `extractExpiresAt` below now read that shape first (old shapes kept as
 * fallbacks), the synthesized-expiry lie is gone, and the requested TTL matches
 * the working client's 600s. The realtime session consuming this token is
 * `lib/gooseCall.ts` (wave 6).
 *
 * NOTE — one deliberate difference from that working reference: it binds the
 * full session config (instructions + tools) into the mint request body
 * (`{expires_after, session}`), producing a "bound" client secret. This app
 * instead mints an UNBOUND token and sends `session.update` over the socket
 * (the pattern proven in this repo by `supabase/functions/voice-pages/bodies.ts`),
 * so Goose's tool set and persona live next to the deck handlers that execute
 * them in `lib/gooseCall.ts`. Both are supported by the API.
 *
 * `transcribeAudio` — POST /v1/stt — DOC-VERIFIED via WebFetch against
 * https://docs.x.ai/developers/model-capabilities/audio/voice: multipart/
 * form-data, a single `file` field, JSON response `{ text }`. This is xAI's
 * OWN dedicated STT endpoint, NOT the OpenAI-compatible
 * `POST /v1/audio/transcriptions` + `model=grok-stt` shape this build task's
 * brief offered as a compatibility fallback — the doc-verified shape sends no
 * `model` field at all (the model is implied by hitting the dedicated
 * endpoint). `VOICE_STT_MODEL` below is kept as a labeling constant for
 * telemetry/UI copy only; it is never sent on the wire.
 *
 * `synthesizeSpeech` — POST /v1/tts — DOC-VERIFIED path + JSON body shape
 * (`text`, `voice_id`, `language`) from the same doc page; response is audio
 * bytes returned directly. The exact name of any response-format/encoding
 * parameter was NOT surfaced by the fetched doc excerpt — COMPATIBILITY-ASSUMED
 * that omitting it yields a sane default (the doc excerpt explicitly says the
 * response is "Audio file in specified format (MP3, μ-law, etc.)", implying a
 * default exists) and this module trusts + forwards whatever `Content-Type`
 * xAI's response carries rather than guessing a param name. `VOICE_TTS_MODEL`
 * is likewise a labeling constant only — `/v1/tts` is itself the grok-tts
 * endpoint, no `model` field in the doc-verified body.
 *
 * Env: `XAI_API_KEY` only (Vercel server env — the key never reaches the
 * client; see the three Next.js routes under `app/cockpit/api/voice/`). A
 * missing key degrades every function below to `{ok:false, error:"voice not
 * configured..."}` — never throws — mirroring `lib/deckChat.ts`'s
 * `answerCardQuestion` degrade pattern for the exact same reason (a missing
 * server secret must never 500 the UI, it should read as "voice unavailable").
 */

const XAI_BASE = "https://api.x.ai/v1";

/** Labeling constants only — see file header: neither `/v1/stt` nor `/v1/tts`
 * takes a `model` field on the wire per the doc-verified request shapes (both
 * are dedicated, single-model endpoints). Exported so logs/telemetry/UI copy
 * have one canonical place to name "which model is this". */
export const VOICE_STT_MODEL = "grok-stt";
export const VOICE_TTS_MODEL = "grok-tts";

/** "Goose" — the voice front-end's name (design doc §6.4; confirmed by the operator,
 * 2026-07-24: "the backseater who feeds the pilot exactly what he needs").
 * Kept HERE, not in `lib/types.ts` (a shared file outside this drone's file
 * ownership) — see this build task's file-ownership list. */
export const VOICE_AGENT_NAME = "Goose";

/** Default xAI TTS voice + language — doc example values (`voice_id: "eve"`,
 * `language: "en"`); no config surface exists yet to let the operator retune this, so
 * it's hardcoded here as the single place to change it later. */
const DEFAULT_TTS_VOICE = "eve";
const DEFAULT_TTS_LANGUAGE = "en";

/** Ephemeral session length requested from xAI, in seconds.
 *
 * VERIFY-BEFORE-P5 RESOLVED (wave 6, 2026-07-25): raised 300 → 600 to match
 * the **working production implementation** in the reference web client
 * (`app/api/realtime/client-secret/route.ts:291` —
 * `expires_after: { seconds: 600 }`). The token gates the WebSocket
 * *handshake*, not the call duration, and 600s gives the browser real headroom
 * between mint and connect (mic-permission prompts, a slow first paint) instead
 * of the tight 5-minute window. `supabase/functions/voice-token/index.ts` still
 * requests 300s; that's the older edge-function path and is left alone here. */
const VOICE_SESSION_TTL_SECONDS = 600;

export type VoiceResult<T> = ({ ok: true } & T) | { ok: false; error: string };

function apiKey(): string | null {
  const key = process.env.XAI_API_KEY;
  return key && key.trim() ? key : null;
}

function notConfigured<T>(): VoiceResult<T> {
  return { ok: false, error: "voice not configured (XAI_API_KEY missing)" };
}

/**
 * Batch transcription of one recorded push-to-talk clip via xAI's dedicated
 * STT endpoint (`grok-stt`, doc-verified `/v1/stt` — see file header).
 * `audio` is the raw clip bytes from the browser's `MediaRecorder` (webm/ogg/
 * mp4 — whatever the browser produced); `filename` only needs a plausible
 * extension for the multipart part, xAI sniffs the real format server-side
 * (doc: "supports 12 formats"). Never throws.
 */
export async function transcribeAudio(
  audio: Blob | ArrayBuffer,
  mime: string,
  filename = "clip.webm",
): Promise<VoiceResult<{ text: string }>> {
  const key = apiKey();
  if (!key) return notConfigured();

  const blob = audio instanceof Blob ? audio : new Blob([audio], { type: mime || "audio/webm" });
  if (!blob.size) return { ok: false, error: "empty audio clip" };

  const form = new FormData();
  form.append("file", blob, filename);

  let res: Response;
  try {
    res = await fetch(`${XAI_BASE}/stt`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: form,
    });
  } catch (e) {
    return { ok: false, error: `stt request failed: ${e instanceof Error ? e.message : String(e)}` };
  }

  const raw = await res.text();
  if (!res.ok) {
    return { ok: false, error: `stt failed (HTTP ${res.status}): ${raw.slice(0, 500)}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "stt returned a non-JSON response" };
  }
  const text =
    typeof (parsed as { text?: unknown })?.text === "string" ? ((parsed as { text: string }).text ?? "") : "";
  if (!text.trim()) {
    return { ok: false, error: "stt returned no transcription (silence or unrecognized audio)" };
  }
  return { ok: true, text: text.trim() };
}

/**
 * Text-to-speech for a card read-aloud via xAI's dedicated TTS endpoint
 * (`grok-tts`, doc-verified `/v1/tts` — see file header). Returns raw audio
 * bytes and whatever `Content-Type` xAI responded with (trusted, not
 * guessed — see file header re: response-format param). Never throws.
 */
export async function synthesizeSpeech(text: string): Promise<VoiceResult<{ audio: ArrayBuffer; mime: string }>> {
  const key = apiKey();
  if (!key) return notConfigured();
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, error: "no text to speak" };

  let res: Response;
  try {
    res = await fetch(`${XAI_BASE}/tts`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        text: trimmed,
        voice_id: DEFAULT_TTS_VOICE,
        language: DEFAULT_TTS_LANGUAGE,
      }),
    });
  } catch (e) {
    return { ok: false, error: `tts request failed: ${e instanceof Error ? e.message : String(e)}` };
  }

  if (!res.ok) {
    const raw = await res.text().catch(() => "");
    return { ok: false, error: `tts failed (HTTP ${res.status}): ${raw.slice(0, 500)}` };
  }
  const buf = await res.arrayBuffer();
  if (!buf.byteLength) return { ok: false, error: "tts returned no audio" };
  const mime = res.headers.get("content-type") || "audio/mpeg";
  return { ok: true, audio: buf, mime };
}

/**
 * Mint a short-lived xAI ephemeral client token for the future P5 browser-
 * direct WebRTC/WebSocket "Goose" realtime session (design doc §6.4/§7 P5).
 * NOT wired to a client realtime session by this P4-voice drone — this is the
 * foundation route P5 will consume (`POST /cockpit/api/voice/session`).
 * Mirrors `supabase/functions/voice-token/index.ts`'s xAI call exactly (same
 * endpoint, same request body) but is a separate, owner-authed Cockpit-app
 * route rather than a cross-service call to that edge function, per the
 * design doc's "server-minted ephemeral token" decision. Never throws.
 */
export async function mintVoiceSessionToken(): Promise<VoiceResult<{ token: string; expires_at: string }>> {
  const key = apiKey();
  if (!key) return notConfigured();

  let res: Response;
  try {
    res = await fetch(`${XAI_BASE}/realtime/client_secrets`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ expires_after: { seconds: VOICE_SESSION_TTL_SECONDS } }),
    });
  } catch (e) {
    return { ok: false, error: `session mint failed: ${e instanceof Error ? e.message : String(e)}` };
  }

  const raw = await res.text();
  if (!res.ok) {
    return { ok: false, error: `session mint failed (HTTP ${res.status}): ${raw.slice(0, 500)}` };
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return { ok: false, error: "session mint returned a non-JSON response" };
  }

  const token = extractEphemeralToken(payload);
  if (!token) return { ok: false, error: "session mint response had no recognizable client secret" };

  return { ok: true, token, expires_at: extractExpiresAt(payload) };
}

/**
 * Extract the ephemeral secret from the xAI `POST /v1/realtime/client_secrets`
 * response body.
 *
 * **VERIFY-BEFORE-P5 RESOLVED (wave 6, 2026-07-25).** The doc excerpt never
 * pinned this shape, so the original was a defensive guess. It is now confirmed
 * against a **working production client**:
 * the reference web client's `app/api/realtime/client-secret/route.ts:308-325` parses the
 * response as `{ value?: string; expires_at?: number }` and returns
 * `data.value` — i.e. the secret is a **top-level `value` string**, and there
 * is no `client_secret` wrapper at all.
 *
 * `value` is therefore checked FIRST (it is the real shape). The remaining
 * branches are kept as harmless fallbacks so this stays compatible with
 * `supabase/functions/voice-pages/bodies.ts#extractEphemeralSecret`, which is
 * handed `vt.client_secret` (the edge function nests the whole payload under
 * that key before returning it) rather than the raw xAI body.
 */
function extractEphemeralToken(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const o = payload as Record<string, unknown>;
  // The confirmed live shape.
  if (typeof o.value === "string" && o.value) return o.value;
  // Fallbacks — a nested/wrapped payload (see doc comment above).
  if (typeof o.client_secret === "string" && o.client_secret) return o.client_secret;
  if (o.client_secret && typeof o.client_secret === "object") {
    const cs = o.client_secret as Record<string, unknown>;
    if (typeof cs.value === "string" && cs.value) return cs.value;
    if (typeof cs.secret === "string" && cs.secret) return cs.secret;
  }
  if (typeof o.secret === "string" && o.secret) return o.secret;
  return "";
}

/**
 * The token's real expiry. Confirmed shape (same working reference,
 * `client-secret/route.ts:310`): `expires_at` is a **Unix timestamp in
 * seconds**. Previously this was synthesized as `now + TTL`, which drifts from
 * the truth by the request's own latency and silently lies if xAI grants a
 * different lifetime than requested. Falls back to the synthesized value only
 * when the field is absent.
 */
function extractExpiresAt(payload: unknown): string {
  const fallback = new Date(Date.now() + VOICE_SESSION_TTL_SECONDS * 1000).toISOString();
  if (!payload || typeof payload !== "object") return fallback;
  const raw = (payload as Record<string, unknown>).expires_at;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return fallback;
  // Seconds → ms. Guard against a server that ever switches to ms.
  const ms = raw > 1e11 ? raw : raw * 1000;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? fallback : d.toISOString();
}
