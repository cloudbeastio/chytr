import { getAnthropicApiKey, reportAnthropicAuth } from "./anthropicKey.ts";
/**
 * Anthropic Messages API (JSON). https://docs.anthropic.com/en/api/messages
 */
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const REQUEST_TIMEOUT_MS = 540_000;
const ANTHROPIC_VERSION = "2023-06-01";

export type AnthropicUsage = {
  input_tokens: number;
  output_tokens: number;
};

export type AnthropicResult = {
  text: string;
  usage: AnthropicUsage;
  model: string;
  /**
   * The API's `stop_reason` for this response (`end_turn`, `max_tokens`,
   * `stop_sequence`, `tool_use`, …), or null if the response shape didn't
   * carry one. `"max_tokens"` means the response was cut off mid-generation —
   * check this explicitly rather than inferring truncation from a downstream
   * JSON parse failure. See the fourth-round classifier-truncation incident,
   * 2026-08-06.
   */
  stopReason: string | null;
};

/**
 * Appended to a routine's system prompt to harden against models (e.g.
 * claude-sonnet-5) that wrap JSON responses in markdown code fences despite an
 * in-body "return ONLY JSON" instruction. Belt #2 alongside `parseModelJson`
 * below — see the classifier/process third-round JSON-fence incident,
 * 2026-08-06.
 */
export const JSON_ONLY_INSTRUCTION =
  "\n\nOutput contract (strict): respond with raw JSON only. Do NOT wrap the JSON " +
  "in a markdown code fence (no ``` of any kind, with or without a `json` tag). " +
  "Do NOT include any prose, preamble, explanation, or commentary before or after " +
  "the JSON. The very first character of your response must be `[` or `{`, and the " +
  "very last character must be the matching `]` or `}` — nothing else in the response.";

/**
 * Thrown by `parseModelJson` on failure. Carries the original, unmodified model
 * output so a failed run's audit/error trail always has the raw text to diagnose
 * from — never just a summarized parse error.
 */
export class ModelJsonParseError extends Error {
  readonly raw: string;
  constructor(message: string, raw: string) {
    super(message);
    this.name = "ModelJsonParseError";
    this.raw = raw;
  }
}

/**
 * Strip a wrapping ```json / ``` fence from `text` the same way `parseModelJson`
 * does — a *complete* fence (open + close) yields its inner content; an
 * unterminated opening fence (truncation cut the response off before the
 * closing ```) has its opener stripped and the remainder returned as-is;
 * anything else passes through unchanged. Shared by `parseModelJson` and
 * `parseModelJsonArrayPartial` so the two never drift on fence handling.
 */
function stripFence(trimmedText: string): string {
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmedText);
  if (fenceMatch) return fenceMatch[1].trim();
  const openFence = /^```(?:json)?\s*/i.exec(trimmedText);
  return openFence ? trimmedText.slice(openFence[0].length) : trimmedText;
}

/**
 * Bracket-match the first top-level JSON array/object out of `text`, honoring
 * string escaping so a `{`/`}`/`[`/`]` inside a quoted string never miscounts
 * depth. Returns null if no balanced top-level value is found (unterminated,
 * or no `[`/`{` at all) — callers fall back to parsing the whole candidate.
 */
function sliceFirstJsonValue(text: string): string | null {
  const start = text.search(/[[{]/);
  if (start === -1) return null;
  const openChar = text[start];
  const closeChar = openChar === "[" ? "]" : "}";
  let depth = 0;
  let inString = false;
  let escapeNext = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escapeNext) {
        escapeNext = false;
      } else if (ch === "\\") {
        escapeNext = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * Parse a JSON array/object out of raw model output, tolerating the two
 * failure modes seen in production: (1) the whole response wrapped in a
 * ```json ... ``` (or bare ```) fence, optionally with leading/trailing prose
 * around it; (2) stray commentary before/after an otherwise-valid JSON value
 * with no fence at all. Never naively `JSON.parse`s the raw text — always
 * strips a wrapping fence first, then bracket-matches the first top-level
 * value out of whatever remains, before parsing.
 *
 * On failure, throws `ModelJsonParseError` with the *original, unmodified*
 * `rawText` attached (`.raw`) — never discard the raw text on a parse failure.
 */
export function parseModelJson(rawText: string): unknown {
  const trimmed = rawText.trim();

  // Belt 1: strip a wrapping ```json / ``` fence, tolerating leading/trailing
  // prose around it (non-anchored, unlike a naive ^...$ fence regex).
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;

  // Belt 2: bracket-match the first top-level JSON value out of the
  // candidate, so stray prose that survives fence-stripping (or was never
  // fenced) doesn't reach JSON.parse.
  const sliced = sliceFirstJsonValue(candidate) ?? candidate;

  try {
    return JSON.parse(sliced);
  } catch (err) {
    const parseMsg = err instanceof Error ? err.message : String(err);
    throw new ModelJsonParseError(
      `model_json_parse_failed: ${parseMsg} — raw (first 500 chars): ${rawText.slice(0, 500)}`,
      rawText,
    );
  }
}

/**
 * Heuristic: does `rawText` look like it was cut off mid-value rather than
 * being complete-but-malformed? True whenever bracket-matching can't find a
 * balanced top-level JSON value after fence-stripping — the same condition
 * that makes `parseModelJson`'s belt 2 fall back to parsing the raw
 * candidate (and fail). Used as the secondary trigger for salvage when the
 * API's `stop_reason` isn't available or isn't `"max_tokens"` (e.g. a
 * mid-stream drop) — see the fourth-round classifier-truncation incident,
 * 2026-08-06.
 */
export function looksTruncated(rawText: string): boolean {
  const candidate = stripFence(rawText.trim());
  return sliceFirstJsonValue(candidate) === null;
}

/**
 * Salvage the complete *leading* elements out of a JSON ARRAY response that
 * was cut off mid-generation (`stop_reason: "max_tokens"`, or any other
 * truncation) — dropping only the incomplete trailing element. Safe for the
 * classifier's array path specifically: discovery re-selects unclassified
 * activities on the next run, so a short batch this run is idempotent, not
 * lossy. Handles truncation mid-object, mid-string, and mid-scalar (e.g. cut
 * inside a UUID) alike, and inside or outside a markdown fence.
 *
 * If the array is not actually truncated (it closes cleanly), returns the
 * fully-parsed array — callers don't need to pre-check that this file's
 * primary `parseModelJson` already failed before calling this.
 *
 * Throws `ModelJsonParseError` (raw text attached) when zero complete
 * elements can be recovered — e.g. the response was truncated before the
 * first element finished, or the text isn't an array at all. Never returns
 * a partially-parsed *element* — an element is either whole or dropped.
 */
export function parseModelJsonArrayPartial(rawText: string): unknown[] {
  const candidate = stripFence(rawText.trim());

  const start = candidate.search(/\[/);
  if (start === -1) {
    throw new ModelJsonParseError(
      `model_json_salvage_failed: no array start found — raw (first 500 chars): ${rawText.slice(0, 500)}`,
      rawText,
    );
  }

  let depth = 0;
  let inString = false;
  let escapeNext = false;
  let lastCompleteItemEnd = -1; // index of the closing '}' of the last fully-formed top-level element

  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inString) {
      if (escapeNext) {
        escapeNext = false;
      } else if (ch === "\\") {
        escapeNext = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "[" || ch === "{") {
      depth++;
      continue;
    }
    if (ch === "]" || ch === "}") {
      const wasDepth = depth;
      depth--;
      // depth 2 → 1 closing on '}' means a top-level array element (an
      // object one level inside the outer array) just finished cleanly.
      if (wasDepth === 2 && ch === "}") {
        lastCompleteItemEnd = i;
      }
      // depth 1 → 0 closing on ']' means the outer array itself closed —
      // it wasn't truncated after all. Try the whole thing as-is first.
      if (wasDepth === 1 && ch === "]") {
        const whole = candidate.slice(start, i + 1);
        try {
          const parsedWhole = JSON.parse(whole);
          if (Array.isArray(parsedWhole)) return parsedWhole;
        } catch {
          /* fall through — malformed despite closing cleanly; use the salvaged prefix below */
        }
      }
      continue;
    }
  }

  if (lastCompleteItemEnd === -1) {
    throw new ModelJsonParseError(
      `model_json_salvage_failed: no complete leading array element found — raw (first 500 chars): ${rawText.slice(0, 500)}`,
      rawText,
    );
  }

  const closedArray = `${candidate.slice(start, lastCompleteItemEnd + 1)}]`;
  try {
    const parsed = JSON.parse(closedArray);
    if (!Array.isArray(parsed)) {
      throw new Error("salvaged value is not an array");
    }
    return parsed;
  } catch (err) {
    const parseMsg = err instanceof Error ? err.message : String(err);
    throw new ModelJsonParseError(
      `model_json_salvage_failed: ${parseMsg} — raw (first 500 chars): ${rawText.slice(0, 500)}`,
      rawText,
    );
  }
}

export async function anthropicMessages(params: {
  model: string;
  system: string;
  userText: string;
  maxTokens?: number;
  /** Pre-resolved workspace key (from getAnthropicApiKey). Omit to resolve it here.
   * The key always comes from Settings > Integrations — there is no env fallback. */
  apiKey?: string;
  /** Which feature is calling, for the 401 alert (e.g. "cb-activity-classifier"). */
  source?: string;
  /** Abort the HTTP call after this many ms (default REQUEST_TIMEOUT_MS). Cron-invoked
   * callers must stay under the 150 s Edge idle timeout (T#######). */
  timeoutMs?: number;
}): Promise<AnthropicResult> {
  const key = (params.apiKey ?? "").trim() || (await getAnthropicApiKey());
  const source = params.source ?? "edge";

  const max_tokens = params.maxTokens ?? 8192;
  const body = {
    model: params.model,
    max_tokens,
    system: params.system,
    messages: [{ role: "user", content: params.userText }],
  };

  const ac = new AbortController();
  const to = setTimeout(() => ac.abort(), params.timeoutMs ?? REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(ANTHROPIC_URL, {
      method: "POST",
      signal: ac.signal,
      headers: {
        "content-type": "application/json",
        "x-api-key": key,
        "anthropic-version": ANTHROPIC_VERSION,
      },
      body: JSON.stringify(body),
    });
    const raw = await res.text();
    if (res.status === 401) await reportAnthropicAuth(false, source, 401);
    if (!res.ok) {
      throw new Error(`anthropic_${res.status}:${raw.slice(0, 500)}`);
    }
    await reportAnthropicAuth(true, source);
    const j = JSON.parse(raw) as {
      content?: Array<{ type?: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
      model?: string;
      stop_reason?: string | null;
    };
    const text = (j.content ?? [])
      .map((b) => (b.type === "text" ? (b.text ?? "") : ""))
      .join("")
      .trim();
    const usage: AnthropicUsage = {
      input_tokens: Number(j.usage?.input_tokens ?? 0),
      output_tokens: Number(j.usage?.output_tokens ?? 0),
    };
    return {
      text,
      usage,
      model: String(j.model ?? params.model),
      stopReason: j.stop_reason ?? null,
    };
  } finally {
    clearTimeout(to);
  }
}
