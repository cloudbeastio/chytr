/**
 * Turn anything a `catch` can receive into a readable string (T#######).
 *
 * Why this exists: supabase-js returns PostgREST failures as PLAIN OBJECTS
 * (`{ message, code, details, hint }`), not `Error` instances. Code that does
 * `e instanceof Error ? e.message : String(e)` therefore records the literal
 * "[object Object]" — which is exactly how 339 decision-worker dead letters lost
 * their real cause (a PGRST106 406 on the `decisions` schema). Use
 * `serializeError` for anything durable (dead letters, routine_runs.error) and
 * `errorMessage` for one-line logs.
 *
 * Pure TS, no Deno/npm imports, so node --test can import it directly.
 */

const DEFAULT_MAX_LEN = 4000;

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === "object" && v !== null;
}

function str(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v.trim() ? v : null;
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
  return null;
}

function safeJson(v: unknown): string {
  const seen = new WeakSet<object>();
  try {
    const out = JSON.stringify(v, (_k, val) => {
      if (typeof val === "bigint") return val.toString();
      if (isRec(val)) {
        if (seen.has(val)) return "[Circular]";
        seen.add(val);
      }
      return val;
    });
    return out ?? String(v);
  } catch {
    try {
      return Object.prototype.toString.call(v);
    } catch {
      return "[unserializable]";
    }
  }
}

/**
 * One-line summary of a non-Error object: PostgREST error, provider HTTP error
 * body (`{ status, error: { type, message } }` / `{ type:'error', error:{...} }`),
 * or a generic object (falls back to JSON).
 */
function describeObject(o: Rec): string {
  const parts: string[] = [];
  const nested = isRec(o.error) ? o.error : null;
  const name = str(o.name);
  const message = str(o.message) ?? (nested ? str(nested.message) : null) ?? str(o.error) ??
    str(o.msg) ?? str(o.error_description);
  const code = str(o.code) ?? (nested ? str(nested.type) ?? str(nested.code) : null);
  const status = str(o.status) ?? str(o.statusCode) ?? str(o.status_code);
  const details = str(o.details);
  const hint = str(o.hint);

  if (status) parts.push(`HTTP ${status}`);
  if (name && name !== "Error") parts.push(name);
  if (code) parts.push(`[${code}]`);
  if (message) parts.push(message);
  if (details) parts.push(`details: ${details}`);
  if (hint) parts.push(`hint: ${hint}`);

  if (!message) {
    // Nothing recognisable — keep the whole payload rather than lose it.
    const body = o.body !== undefined ? o.body : o;
    parts.push(typeof body === "string" ? body : safeJson(body));
  }
  return parts.join(" ");
}

function clip(s: string, maxLen: number): string {
  return s.length > maxLen ? `${s.slice(0, maxLen - 15)}…[truncated]` : s;
}

/** Short, single-line message — safe for console logs. Never "[object Object]". */
export function errorMessage(e: unknown): string {
  if (e instanceof Error) {
    const head = e.name && e.name !== "Error" ? `${e.name}: ${e.message}` : e.message;
    return head || e.name || "Error";
  }
  if (typeof e === "string") return e || "(empty error string)";
  if (e === null || e === undefined) return `(thrown ${String(e)})`;
  if (isRec(e)) return describeObject(e);
  return String(e);
}

/**
 * Full serialization for durable records: message + stack, plus `cause` and any
 * PostgREST/provider fields. Bounded to `maxLen` chars.
 */
export function serializeError(e: unknown, maxLen = DEFAULT_MAX_LEN): string {
  const lines: string[] = [];
  let cur: unknown = e;
  for (let depth = 0; depth < 4 && (depth === 0 || cur !== undefined); depth++) {
    const prefix = depth === 0 ? "" : "caused by: ";
    if (cur instanceof Error) {
      lines.push(prefix + errorMessage(cur));
      const extra = cur as unknown as Rec;
      for (const k of ["code", "status", "details", "hint", "raw"]) {
        const v = str(extra[k]);
        if (v) lines.push(`${k}: ${v}`);
      }
      if (cur.stack) {
        // Stack's first line repeats the message; keep the frames only.
        const frames = cur.stack.split("\n").filter((l) => /^\s+at\s/.test(l));
        if (frames.length) lines.push(frames.join("\n"));
      }
      cur = (cur as { cause?: unknown }).cause;
    } else {
      lines.push(prefix + errorMessage(cur));
      cur = undefined;
    }
  }
  return clip(lines.join("\n"), maxLen);
}
