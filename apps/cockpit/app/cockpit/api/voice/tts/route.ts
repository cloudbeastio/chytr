import { jsonErr, readJson, requireUser } from "@/lib/api/http";
import { synthesizeSpeech } from "@/lib/voice";

/**
 * POST /cockpit/api/voice/tts — "Goose" drive-mode card read-aloud (design
 * doc §6.4/§7 P4-voice). Turn-based only (REVIEW-FIX #1): one text-in,
 * audio-out round-trip per call, no streaming socket.
 *
 * Body: `{ text: string }` (≤600 chars — a card's title + IRAC issue/
 * conclusion, not a full transcript; enforced below).
 * Response: on success, the raw audio bytes with the upstream `Content-Type`
 * xAI returned (see `lib/voice.ts` header re: not guessing a format param)
 * and `Cache-Control: no-store` (spoken text is per-request, never cacheable).
 * On failure (including a missing `XAI_API_KEY`), a JSON error body via
 * `jsonErr` — the client must branch on `res.ok`, unlike the JSON-only
 * `/cockpit/api/deck/chat` route, because a successful response here IS the
 * payload (audio bytes), not a JSON envelope.
 *
 * Auth: session-gated via `requireUser()`, identical to every other
 * `/cockpit/api/deck/*` and `/cockpit/api/voice/*` route in this build.
 */

const MAX_TTS_CHARS = 600;

type TtsRequestBody = { text?: unknown };

export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const body = await readJson<TtsRequestBody>(request);
  if (!body) return jsonErr("malformed JSON body");

  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text) return jsonErr("text is required", 400);
  if (text.length > MAX_TTS_CHARS) {
    return jsonErr(`text too long (max ${MAX_TTS_CHARS} chars)`, 400);
  }

  try {
    const result = await synthesizeSpeech(text);
    if (!result.ok) return jsonErr(result.error, 502);

    return new Response(result.audio, {
      status: 200,
      headers: {
        "Content-Type": result.mime,
        "Cache-Control": "no-store",
        "Content-Length": String(result.audio.byteLength),
      },
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
