/**
 * Workflow trigger `input_schema` validator — the TS mirror of the DB subset
 * (declarative-workflow-triggers Revision 2, M2).
 *
 * This is deliberately NOT JSON Schema 2020-12. The supported subset is:
 *   type            string | number | integer | boolean | object | array | null
 *   required        string[]            (object only)
 *   properties      { key: schema }     (object only)
 *   enum            any[]               (strict equality / deep-equal for JSON)
 *   format          "uuid" | "date-time" (string only)
 *   additionalProperties  boolean       (object only; default true)
 *
 * Anything else in a schema is ignored (never an error), exactly like the DB
 * validator. Keep the two in lockstep: the RPC `workflow_trigger_enqueue` re-validates
 * authoritatively; this copy gives the route a fast 400 with the same `details` shape.
 *
 * Erasable TS syntax only — unit-tested directly by node (type stripping).
 */

export type InputSchema = {
  type?: string;
  required?: string[];
  properties?: Record<string, InputSchema>;
  enum?: unknown[];
  format?: string;
  additionalProperties?: boolean;
  [k: string]: unknown;
};

export type InputIssue = { path: string; message: string };
export type InputValidation = { ok: true } | { ok: false; errors: InputIssue[] };

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// RFC 3339 date-time with mandatory offset or Z.
const DATE_TIME_RE =
  /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function typeOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v; // string | boolean | object
}

function typeMatches(expected: string, v: unknown): boolean {
  const actual = typeOf(v);
  if (expected === "number") return actual === "number" || actual === "integer";
  return expected === actual;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function isValidDateTime(s: string): boolean {
  return DATE_TIME_RE.test(s) && !Number.isNaN(Date.parse(s));
}

function walk(
  schema: InputSchema,
  value: unknown,
  path: string,
  errors: InputIssue[],
): void {
  const here = path || "$";

  if (typeof schema.type === "string" && !typeMatches(schema.type, value)) {
    errors.push({
      path: here,
      message: `expected ${schema.type}, got ${typeOf(value)}`,
    });
    return; // structural checks below would only cascade
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((e) => deepEqual(e, value))) {
    errors.push({
      path: here,
      message: `must be one of ${JSON.stringify(schema.enum)}`,
    });
  }

  if (schema.format === "uuid" && typeof value === "string" && !UUID_RE.test(value)) {
    errors.push({ path: here, message: "must be a uuid" });
  }
  if (
    schema.format === "date-time" &&
    typeof value === "string" &&
    !isValidDateTime(value)
  ) {
    errors.push({ path: here, message: "must be an RFC 3339 date-time" });
  }

  if (isPlainObject(value)) {
    const props = isPlainObject(schema.properties) ? schema.properties : {};
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!(key in value) || value[key] === undefined) {
          errors.push({
            path: path ? `${path}.${key}` : key,
            message: "required",
          });
        }
      }
    }
    for (const [key, sub] of Object.entries(props)) {
      if (key in value && value[key] !== undefined && isPlainObject(sub)) {
        walk(sub as InputSchema, value[key], path ? `${path}.${key}` : key, errors);
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in props)) {
          errors.push({
            path: path ? `${path}.${key}` : key,
            message: "additional property not allowed",
          });
        }
      }
    }
  }
}

/** Validate `input` against the supported `input_schema` subset. */
export function validateWorkflowInput(
  schema: unknown,
  input: unknown,
): InputValidation {
  // A template with no declared contract accepts any object input.
  if (!isPlainObject(schema)) {
    return isPlainObject(input)
      ? { ok: true }
      : { ok: false, errors: [{ path: "$", message: "expected object, got " + typeOf(input) }] };
  }
  const errors: InputIssue[] = [];
  walk(schema as InputSchema, input, "", errors);
  return errors.length ? { ok: false, errors } : { ok: true };
}
