/**
 * Parse Cursor Cloud Agents run SSE `data:` payloads into UI transcript parts.
 * Unknown / noise events are dropped so the canvas shows prose, not raw JSON.
 */

export type StreamPart =
  | { kind: "assistant"; text: string }
  | { kind: "tool"; name: string; summary: string; status?: string }
  | { kind: "status"; text: string }
  | { kind: "user"; text: string }
  | { kind: "system"; text: string };

type Json = Record<string, unknown>;

function asRec(v: unknown): Json | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** Keep whitespace — text-delta tokens often start with a space. */
function rawStr(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

/** Fold one SSE data payload into the transcript. Mutates `parts` in place. */
export function applyStreamPayload(parts: StreamPart[], raw: string): void {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "[DONE]") return;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // Non-JSON line — keep as system note (rare).
    parts.push({ kind: "system", text: trimmed.slice(0, 400) });
    return;
  }

  const root = asRec(parsed);
  if (!root) return;

  const type = str(root.type) ?? str(root.event) ?? "";

  // Assistant prose deltas — append into last assistant bubble.
  if (
    type === "text-delta" ||
    type === "response-text-delta" ||
    type === "assistant-text-delta" ||
    type === "message-delta"
  ) {
    const delta =
      rawStr(root.text) ??
      rawStr(root.delta) ??
      rawStr(asRec(root.delta)?.text) ??
      "";
    if (delta === "") return;
    const last = parts[parts.length - 1];
    if (last?.kind === "assistant") {
      last.text += delta;
    } else {
      parts.push({ kind: "assistant", text: delta });
    }
    return;
  }

  // Full text chunks (some APIs send complete messages).
  if (type === "text" || type === "message" || type === "assistant_message") {
    const text =
      str(root.text) ??
      str(root.content) ??
      str(asRec(root.message)?.content) ??
      "";
    if (text) parts.push({ kind: "assistant", text });
    return;
  }

  // Tool activity.
  if (
    type === "tool-call" ||
    type === "tool_call" ||
    type === "tool-start" ||
    type === "tool-result" ||
    type === "tool_result"
  ) {
    const name =
      str(root.name) ??
      str(root.tool) ??
      str(root.toolName) ??
      str(asRec(root.toolCall)?.name) ??
      "tool";
    const summary =
      str(root.summary) ??
      str(root.result) ??
      str(root.output) ??
      str(root.input) ??
      str(root.status) ??
      name;
    parts.push({
      kind: "tool",
      name,
      summary: summary.slice(0, 500),
      status: str(root.status) ?? undefined,
    });
    return;
  }

  // Lifecycle / status (keep sparse).
  if (
    type === "status" ||
    type === "run-status" ||
    type === "agent-status" ||
    type === "error"
  ) {
    const text =
      str(root.message) ??
      str(root.status) ??
      str(root.error) ??
      type;
    parts.push({ kind: "status", text: text.slice(0, 300) });
    return;
  }

  // Noise — ignore token accounting, heartbeats, thinking tokens unless useful.
  if (
    type === "token-delta" ||
    type === "usage" ||
    type === "heartbeat" ||
    type === "ping" ||
    type === "thinking-delta" ||
    type === "reasoning-delta"
  ) {
    return;
  }

  // Nested `delta` with type elsewhere.
  const nested = asRec(root.delta);
  if (nested && (str(nested.type) === "text-delta" || str(nested.text))) {
    applyStreamPayload(parts, JSON.stringify(nested));
    return;
  }
}

/** Collapse parts to a stable render list (assistant bubbles already merged). */
export function cloneStreamParts(parts: StreamPart[]): StreamPart[] {
  return parts.map((p) => ({ ...p }));
}
