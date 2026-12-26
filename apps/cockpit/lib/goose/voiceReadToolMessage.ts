/** Cap read-tool payloads returned to xAI Realtime (`function_call_output`). */
export const VOICE_READ_TOOL_MESSAGE_MAX_CHARS = 5000;

export function voiceReadToolPayloadMessage(result: Record<string, unknown>): string {
  if (typeof result.error === "string" && result.error.trim()) {
    return result.error.trim().slice(0, 500);
  }
  let text = JSON.stringify(result);
  if (text.length > VOICE_READ_TOOL_MESSAGE_MAX_CHARS) {
    text = `${text.slice(0, VOICE_READ_TOOL_MESSAGE_MAX_CHARS)}…[truncated]`;
  }
  return text;
}