/**
 * Closed answer-space check for classifier question sets (T#######).
 *
 * Mirrors `decisions.normalize_questions` in
 * `supabase/migrations/(earlier migration)`.
 * The RPC re-validates; this copy gives the Cockpit route a fast 400.
 * `bool` is the settings-copy name for the yes/no space and is stored as
 * `noul` (the decisions.answers answer_type).
 *
 * Erasable TS only — unit-tested directly by node (type stripping).
 */

export const FLOW_KEY_RE =
  /^[a-z][a-z0-9_]{0,40}(\.[a-z][a-z0-9_]{0,40}){0,3}$/;

export type QuestionIssue = { path: string; message: string };

export type NormalizedQuestion =
  | { type: "choice"; instructions?: string; choices: string[] }
  | { type: "score"; instructions?: string; min: number; max: number }
  | { type: "noul"; instructions?: string };

export type QuestionNormalize =
  | { ok: true; questions: Record<string, NormalizedQuestion> }
  | { ok: false; errors: QuestionIssue[] };

const KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function instructionsOf(
  raw: Record<string, unknown>,
  path: string,
  errors: QuestionIssue[],
): string | undefined {
  if (raw.instructions == null || raw.instructions === "") return undefined;
  if (typeof raw.instructions !== "string") {
    errors.push({ path, message: "instructions must be a string" });
    return undefined;
  }
  const text = raw.instructions.trim();
  if (!text) return undefined;
  if (text.length > 2000) {
    errors.push({ path, message: "instructions too long" });
    return undefined;
  }
  return text;
}

function withInstructions<T extends NormalizedQuestion>(
  base: T,
  instructions: string | undefined,
): T {
  if (!instructions) return base;
  return { ...base, instructions };
}

export function normalizeQuestions(input: unknown): QuestionNormalize {
  const errors: QuestionIssue[] = [];
  if (!isPlainObject(input)) {
    return { ok: false, errors: [{ path: "questions", message: "must be an object" }] };
  }
  const keys = Object.keys(input);
  if (keys.length < 1) {
    return { ok: false, errors: [{ path: "questions", message: "at least one question" }] };
  }
  if (keys.length > 32) {
    return { ok: false, errors: [{ path: "questions", message: "at most 32 questions" }] };
  }

  const questions: Record<string, NormalizedQuestion> = {};
  for (const key of keys) {
    const path = `questions.${key}`;
    if (!KEY_RE.test(key)) {
      errors.push({ path, message: "key must match [a-z][a-z0-9_]{0,63}" });
      continue;
    }
    const raw = input[key];
    if (!isPlainObject(raw)) {
      errors.push({ path, message: "must be an object" });
      continue;
    }
    const typeRaw = typeof raw.type === "string" ? raw.type.trim().toLowerCase() : "";
    const instructions = instructionsOf(raw, `${path}.instructions`, errors);
    if (typeRaw === "choice") {
      questions[key] = withInstructions(
        { type: "choice", choices: choiceList(raw.choices, path, errors) },
        instructions,
      );
    } else if (typeRaw === "score") {
      questions[key] = withInstructions(
        { type: "score", ...scoreBounds(raw, path, errors) },
        instructions,
      );
    } else if (typeRaw === "bool" || typeRaw === "noul") {
      questions[key] = withInstructions({ type: "noul" }, instructions);
    } else {
      errors.push({ path: `${path}.type`, message: "type must be choice, score, or bool" });
    }
  }

  if (errors.length) return { ok: false, errors };
  return { ok: true, questions };
}

function choiceList(value: unknown, path: string, errors: QuestionIssue[]): string[] {
  if (!Array.isArray(value)) {
    errors.push({ path: `${path}.choices`, message: "choices must be an array" });
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      errors.push({ path: `${path}.choices`, message: "choices must be strings" });
      return [];
    }
    const choice = item.trim();
    if (!choice || choice.length > 80) {
      errors.push({ path: `${path}.choices`, message: "choice must be 1..80 chars" });
      return [];
    }
    if (seen.has(choice)) {
      errors.push({ path: `${path}.choices`, message: `duplicate choice ${choice}` });
      return [];
    }
    seen.add(choice);
    out.push(choice);
  }
  if (out.length < 2 || out.length > 24) {
    errors.push({ path: `${path}.choices`, message: "needs 2..24 choices" });
    return [];
  }
  return out;
}

function scoreBounds(
  raw: Record<string, unknown>,
  path: string,
  errors: QuestionIssue[],
): { min: number; max: number } {
  const min = bound(raw.min, `${path}.min`, 0, errors);
  const max = bound(raw.max, `${path}.max`, 1, errors);
  if (min >= max) {
    errors.push({ path, message: "score min must be < max" });
  }
  return { min, max };
}

function bound(value: unknown, path: string, fallback: number, errors: QuestionIssue[]): number {
  if (value == null || value === "") return fallback;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    errors.push({ path, message: "must be a number" });
    return fallback;
  }
  return value;
}

export function assertFlowKey(flowKey: string): QuestionIssue | null {
  const key = flowKey.trim();
  if (!FLOW_KEY_RE.test(key)) {
    return { path: "flow_key", message: "must match [a-z][a-z0-9_]* with optional dotted segments" };
  }
  return null;
}

export function assertDescription(description: string): QuestionIssue | null {
  const text = description.trim();
  if (text.length < 1 || text.length > 500) {
    return { path: "description", message: "required (1..500)" };
  }
  return null;
}
