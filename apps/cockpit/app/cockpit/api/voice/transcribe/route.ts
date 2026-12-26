import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { transcribeAudio } from "@/lib/voice";

/**
 * POST /cockpit/api/voice/transcribe — "Goose" drive-mode push-to-talk
 * transcription (design doc §6.4/§7 P4-voice). Turn-based only (REVIEW-FIX
 * #1): the client records ONE utterance client-side (MediaRecorder), stops,
 * and POSTs the finished clip here as a raw body — there is no streaming
 * socket on this route, so it is safe on Vercel's serverless runtime.
 *
 * Body: raw audio bytes (webm/ogg/mp4 — whatever `MediaRecorder` produced),
 * `Content-Type` set to the clip's real mime type by the caller.
 * Response: `{ok: true, text: string} | {ok: false, error: string}` — always
 * HTTP 200 on a well-formed request (via `jsonOk`) so a missing `XAI_API_KEY`
 * or an xAI failure reads as a graceful "voice unavailable" state client-side
 * rather than a thrown fetch error, mirroring `/cockpit/api/deck/chat`'s
 * degrade contract.
 *
 * Auth: session-gated via `requireUser()`, identical to every other
 * `/cockpit/api/deck/*` and `/cockpit/api/voice/*` route in this build.
 */

/** Push-to-talk clips are a few seconds of speech — 2MB is generous headroom
 * (well over a minute of compressed webm/opus) while still bounding the
 * request body on a serverless route. */
const MAX_AUDIO_BYTES = 2 * 1024 * 1024;

export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const contentLength = request.headers.get("content-length");
  if (contentLength && Number(contentLength) > MAX_AUDIO_BYTES) {
    return jsonErr(`audio too large (max ${MAX_AUDIO_BYTES} bytes)`, 413);
  }

  const mime = request.headers.get("content-type") || "audio/webm";

  let buf: ArrayBuffer;
  try {
    buf = await request.arrayBuffer();
  } catch {
    return jsonErr("could not read audio body", 400);
  }
  if (!buf.byteLength) return jsonErr("empty audio body", 400);
  if (buf.byteLength > MAX_AUDIO_BYTES) {
    return jsonErr(`audio too large (max ${MAX_AUDIO_BYTES} bytes)`, 413);
  }

  try {
    const result = await transcribeAudio(buf, mime);
    return jsonOk(result);
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
