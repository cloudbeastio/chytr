import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { mintVoiceSessionToken } from "@/lib/voice";

/**
 * POST /cockpit/api/voice/session — mints a short-lived xAI ephemeral client
 * token (`xai-client-secret....`) for the future P5 browser-direct WebRTC/
 * WebSocket "Goose" realtime session (design doc §6.4/§7 P5). This route is
 * the P5 foundation shipped alongside P4-voice, per this build task's file
 * ownership — it is NOT called by anything in P4-voice's turn-based drive
 * mode (`VoiceControls.tsx` never hits this route; it only uses
 * `/voice/transcribe` and `/voice/tts`).
 *
 * The real `XAI_API_KEY` never leaves the Vercel server env — this route
 * returns only the short-lived token + its expiry. Response:
 * `{ok: true, token: string, expires_at: string} | {ok: false, error: string}`.
 *
 * VERIFY-BEFORE-P5: the ephemeral-token mint request/response shape is
 * doc-verified (see `lib/voice.ts` header), but the full round-trip into a
 * working realtime WebRTC session with tool-call reliability is the explicit
 * P5 spike per the design doc §7 — this route alone does not prove that.
 *
 * Auth: session-gated via `requireUser()`, identical to every other
 * `/cockpit/api/deck/*` and `/cockpit/api/voice/*` route in this build.
 */
export async function POST() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  try {
    const result = await mintVoiceSessionToken();
    return jsonOk(result);
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
