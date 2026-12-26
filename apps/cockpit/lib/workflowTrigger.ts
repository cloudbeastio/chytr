/**
 * Declarative workflow trigger — form <-> JSON (design
 * docs/designs/declarative-workflow-triggers.md §3.1/§3.3, Rev 2 M1/M2/M3/R7).
 *
 * Pure module: no React, no `@/` runtime imports (the node test runner loads
 * this file directly). The DB (`workflow_template_validate_trigger`) is the
 * authority; everything here is a courtesy for fast client-side feedback.
 */

export const TRIGGER_MAX_PREDICATES = 20;
export const TRIGGER_MAX_BYTES = 4096;

export type TriggerOp =
  | "eq"
  | "neq"
  | "in"
  | "nin"
  | "gte"
  | "lte"
  | "is_null"
  | "not_null"
  | "within_days"
  | "matches_any";

export const TRIGGER_OPS: { id: TriggerOp; label: string }[] = [
  { id: "eq", label: "is" },
  { id: "neq", label: "is not" },
  { id: "in", label: "is one of" },
  { id: "nin", label: "is none of" },
  { id: "gte", label: "at least" },
  { id: "lte", label: "at most" },
  { id: "is_null", label: "is empty" },
  { id: "not_null", label: "is set" },
  { id: "within_days", label: "within days of now" },
  { id: "matches_any", label: "contains any of" },
];

const LIST_OPS: TriggerOp[] = ["in", "nin", "matches_any"];
const NUMERIC_OPS: TriggerOp[] = ["gte", "lte", "within_days"];
const NO_VALUE_OPS: TriggerOp[] = ["is_null", "not_null"];

export type EventOp = "insert" | "update" | "delete";

export type TriggerColumn = {
  name: string;
  type: "text" | "number" | "boolean" | "timestamp" | "uuid";
  virtual?: boolean;
};

export type TriggerObject = {
  object: string;
  /** Ops offered in the UI. `delete` is deferred (design Q5). */
  ops: EventOp[];
  columns: TriggerColumn[];
};

/**
 * Client mirror of `workflow_trigger_objects`. Only `activities` hooks in
 * Phase A. Server validation is authoritative; this just drives the pickers.
 */
export const TRIGGER_OBJECTS: TriggerObject[] = [
  {
    object: "activities",
    ops: ["insert", "update"],
    columns: [
      { name: "id", type: "uuid" },
      { name: "type", type: "text" },
      { name: "source", type: "text" },
      { name: "source_id", type: "text" },
      { name: "status", type: "text" },
      { name: "summary", type: "text" },
      { name: "occurred_at", type: "timestamp" },
      { name: "quality_class", type: "text" },
      { name: "extraction_run_id", type: "uuid" },
      { name: "timed", type: "boolean", virtual: true },
      { name: "attendee_count", type: "number", virtual: true },
    ],
  },
];

export type TriggerMode = "shadow_match" | "live" | "off";

export function triggerModeInfo(mode: string | null | undefined): {
  label: string;
  tone: "shadow" | "live" | "off";
  hint: string;
} {
  if (mode === "live") {
    return { label: "live", tone: "live", hint: "Matches launch the run." };
  }
  if (mode === "off") {
    return { label: "off", tone: "off", hint: "Trigger is not evaluated." };
  }
  return {
    label: "shadow_match",
    tone: "shadow",
    hint: "Evaluate only — matches are recorded as would_start, nothing launches.",
  };
}

export type Predicate = { col: string; op: TriggerOp; value?: unknown };
export type PredicateGroup = { all?: Predicate[]; any?: Predicate[] };

export type TriggerJson = {
  version: 1;
  kind: "db_event" | "manual";
  event?: {
    object: string;
    ops: EventOp[];
    watch_columns?: string[];
  };
  match?: PredicateGroup;
  exclude?: PredicateGroup;
  dedupe_key?: string;
  reason_map?: Record<string, string>;
  input_map?: Record<string, string>;
};

export type InputSchemaJson = {
  type: "object";
  required?: string[];
  properties: Record<string, { type: string; format?: string }>;
  additionalProperties: boolean;
};

export type InputFieldType = "string" | "uuid" | "date-time" | "number" | "boolean";

export const INPUT_TYPES: InputFieldType[] = [
  "string",
  "uuid",
  "date-time",
  "number",
  "boolean",
];

export type PredicateRow = { col: string; op: TriggerOp; value: string };

export type InputRow = {
  name: string;
  type: InputFieldType;
  required: boolean;
  /** "{{col}}", "{{old.col}}", a literal, or "" (caller supplies). */
  from: string;
};

export type TriggerEngine = "classic" | "pgflow";

export type TriggerForm = {
  /** false => no trigger saved (trigger column null). */
  declared: boolean;
  kind: "db_event" | "manual";
  object: string;
  ops: Record<EventOp, boolean>;
  watchColumns: string;
  matchMode: "all" | "any";
  match: PredicateRow[];
  excludeMode: "all" | "any";
  exclude: PredicateRow[];
  dedupeKey: string;
  inputs: InputRow[];
  engine: TriggerEngine;
  flowSlug: string;
};

export function emptyTriggerForm(): TriggerForm {
  return {
    declared: false,
    kind: "db_event",
    object: "activities",
    ops: { insert: true, update: true, delete: false },
    watchColumns: "",
    matchMode: "all",
    match: [],
    excludeMode: "any",
    exclude: [],
    dedupeKey: "",
    inputs: [],
    engine: "classic",
    flowSlug: "",
  };
}

export function columnsFor(object: string): TriggerColumn[] {
  return TRIGGER_OBJECTS.find((o) => o.object === object)?.columns ?? [];
}

function columnType(object: string, col: string): TriggerColumn["type"] {
  return columnsFor(object).find((c) => c.name === col)?.type ?? "text";
}

function splitList(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Parse a predicate row's text value into the JSON value for its op/column. */
export function parsePredicateValue(
  object: string,
  col: string,
  op: TriggerOp,
  raw: string,
): unknown {
  if (NO_VALUE_OPS.includes(op)) return undefined;
  if (NUMERIC_OPS.includes(op)) {
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  }
  const type = columnType(object, col);
  const one = (s: string): unknown => {
    if (type === "boolean") return s.trim().toLowerCase() === "true";
    if (type === "number") {
      const n = Number(s);
      return Number.isFinite(n) ? n : s;
    }
    return s;
  };
  if (LIST_OPS.includes(op)) return splitList(raw).map((s) => one(s));
  return one(raw.trim());
}

export function formatPredicateValue(op: TriggerOp, value: unknown): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.map((v) => String(v)).join(", ");
  return String(value);
}

function rowsToPredicates(object: string, rows: PredicateRow[]): Predicate[] {
  return rows
    .filter((r) => r.col.trim())
    .map((r) => {
      const p: Predicate = { col: r.col.trim(), op: r.op };
      const v = parsePredicateValue(object, p.col, r.op, r.value);
      if (v !== undefined) p.value = v;
      return p;
    });
}

function predicatesToRows(group: PredicateGroup | undefined): {
  mode: "all" | "any";
  rows: PredicateRow[];
} {
  const mode: "all" | "any" = group?.any && !group.all ? "any" : "all";
  const list = (mode === "any" ? group?.any : group?.all) ?? [];
  return {
    mode,
    rows: list.map((p) => ({
      col: String(p.col ?? ""),
      op: p.op,
      value: formatPredicateValue(p.op, p.value),
    })),
  };
}

function groupFromRows(
  object: string,
  mode: "all" | "any",
  rows: PredicateRow[],
): PredicateGroup | undefined {
  const preds = rowsToPredicates(object, rows);
  if (!preds.length) return undefined;
  return mode === "any" ? { any: preds } : { all: preds };
}

function schemaProp(type: InputFieldType): { type: string; format?: string } {
  if (type === "uuid") return { type: "string", format: "uuid" };
  if (type === "date-time") return { type: "string", format: "date-time" };
  return { type };
}

function inputTypeFromProp(p: { type?: string; format?: string }): InputFieldType {
  if (p?.format === "uuid") return "uuid";
  if (p?.format === "date-time") return "date-time";
  if (p?.type === "number" || p?.type === "integer") return "number";
  if (p?.type === "boolean") return "boolean";
  return "string";
}

/**
 * Form -> `{trigger, input_schema}` as persisted. Both null when the template
 * has no declared trigger and no inputs (manual-only legacy template).
 */
export function triggerFromForm(f: TriggerForm): {
  trigger: TriggerJson | null;
  input_schema: InputSchemaJson | null;
} {
  const named = f.inputs.filter((i) => i.name.trim());
  const input_schema: InputSchemaJson | null = named.length
    ? {
        type: "object",
        required: named.filter((i) => i.required).map((i) => i.name.trim()),
        properties: Object.fromEntries(
          named.map((i) => [i.name.trim(), schemaProp(i.type)]),
        ),
        additionalProperties: false,
      }
    : null;
  if (input_schema && input_schema.required?.length === 0) {
    delete input_schema.required;
  }

  if (!f.declared) return { trigger: null, input_schema };

  if (f.kind === "manual") {
    return {
      trigger: { version: 1, kind: "manual" },
      input_schema,
    };
  }

  const ops = (Object.keys(f.ops) as EventOp[]).filter((o) => f.ops[o]);
  const watch = splitList(f.watchColumns);
  const trigger: TriggerJson = {
    version: 1,
    kind: "db_event",
    event: {
      object: f.object,
      ops,
      ...(watch.length ? { watch_columns: watch } : {}),
    },
  };
  const match = groupFromRows(f.object, f.matchMode, f.match);
  if (match) trigger.match = match;
  const exclude = groupFromRows(f.object, f.excludeMode, f.exclude);
  if (exclude) trigger.exclude = exclude;
  if (f.dedupeKey.trim()) trigger.dedupe_key = f.dedupeKey.trim();
  const inputMap: Record<string, string> = {};
  for (const i of named) {
    if (i.from.trim()) inputMap[i.name.trim()] = i.from.trim();
  }
  if (Object.keys(inputMap).length) trigger.input_map = inputMap;
  return { trigger, input_schema };
}

/** Persisted `{trigger, input_schema, engine, flow_slug}` -> form state. */
export function formFromTrigger(
  trigger: TriggerJson | null | undefined,
  inputSchema: InputSchemaJson | null | undefined,
  engine?: string | null,
  flowSlug?: string | null,
): TriggerForm {
  const f = emptyTriggerForm();
  f.engine = engine === "pgflow" ? "pgflow" : "classic";
  f.flowSlug = flowSlug ?? "";
  const inputMap = trigger?.input_map ?? {};
  const required = new Set(inputSchema?.required ?? []);
  f.inputs = Object.entries(inputSchema?.properties ?? {}).map(([name, p]) => ({
    name,
    type: inputTypeFromProp(p),
    required: required.has(name),
    from: inputMap[name] ?? "",
  }));
  if (!trigger) return f;
  f.declared = true;
  f.kind = trigger.kind === "manual" ? "manual" : "db_event";
  if (trigger.event) {
    f.object = trigger.event.object || f.object;
    f.ops = {
      insert: trigger.event.ops?.includes("insert") ?? false,
      update: trigger.event.ops?.includes("update") ?? false,
      delete: trigger.event.ops?.includes("delete") ?? false,
    };
    f.watchColumns = (trigger.event.watch_columns ?? []).join(", ");
  }
  const m = predicatesToRows(trigger.match);
  f.matchMode = m.mode;
  f.match = m.rows;
  const x = predicatesToRows(trigger.exclude);
  f.excludeMode = trigger.exclude?.all && !trigger.exclude.any ? "all" : "any";
  f.exclude = x.rows;
  f.dedupeKey = trigger.dedupe_key ?? "";
  return f;
}

export type TriggerPresetId = "blank" | "calendar_brief" | "notion_extract";

/**
 * Presets SEED the form; they are not the source of truth (design §7). Mirrors
 * the legacy `starterFilter()` / `starterClientKey()` in workflowSetup.ts,
 * translated into the predicate DSL.
 */
export function presetTriggerForm(id: TriggerPresetId): TriggerForm {
  const f = emptyTriggerForm();
  if (id === "calendar_brief") {
    f.declared = true;
    f.match = [
      { col: "type", op: "eq", value: "calendar_event" },
      { col: "status", op: "nin", value: "cancelled" },
      { col: "timed", op: "eq", value: "true" },
      { col: "attendee_count", op: "gte", value: "1" },
      { col: "occurred_at", op: "within_days", value: "14" },
    ];
    f.dedupeKey = "brief:{{event_id}}";
    f.inputs = [
      { name: "activity_id", type: "uuid", required: true, from: "{{id}}" },
      { name: "event_id", type: "string", required: false, from: "{{source_id}}" },
      { name: "occurred_at", type: "date-time", required: false, from: "{{occurred_at}}" },
    ];
  } else if (id === "notion_extract") {
    f.declared = true;
    f.match = [
      { col: "type", op: "eq", value: "meeting_note" },
      { col: "source", op: "eq", value: "notion" },
    ];
    f.dedupeKey = "notion:{{source_id}}";
    f.inputs = [
      { name: "notion_page_id", type: "string", required: true, from: "{{source_id}}" },
      { name: "activity_id", type: "uuid", required: true, from: "{{id}}" },
    ];
  }
  return f;
}

/* ------------------------------------------------------------------ *
 * Bounds + local validation
 * ------------------------------------------------------------------ */

export type TriggerError = { path: string; message: string };

export function countPredicates(t: TriggerJson | null): number {
  if (!t) return 0;
  const n = (g?: PredicateGroup) => (g?.all?.length ?? 0) + (g?.any?.length ?? 0);
  return n(t.match) + n(t.exclude);
}

export function triggerByteSize(
  t: TriggerJson | null,
  s?: InputSchemaJson | null,
): number {
  const enc = new TextEncoder();
  return (
    enc.encode(JSON.stringify(t ?? null)).length +
    (s ? enc.encode(JSON.stringify(s)).length : 0)
  );
}

/** Design Rev 2 M1 bounds + obvious structural errors, before hitting the DB. */
export function validateTriggerClientSide(f: TriggerForm): TriggerError[] {
  const errors: TriggerError[] = [];
  const { trigger, input_schema } = triggerFromForm(f);

  if (countPredicates(trigger) > TRIGGER_MAX_PREDICATES) {
    errors.push({
      path: "trigger",
      message: `at most ${TRIGGER_MAX_PREDICATES} predicates (found ${countPredicates(trigger)})`,
    });
  }
  if (triggerByteSize(trigger) > TRIGGER_MAX_BYTES) {
    errors.push({
      path: "trigger",
      message: `trigger exceeds ${TRIGGER_MAX_BYTES} bytes`,
    });
  }
  if (input_schema && triggerByteSize(null, input_schema) - 4 > TRIGGER_MAX_BYTES) {
    errors.push({
      path: "input_schema",
      message: `input schema exceeds ${TRIGGER_MAX_BYTES} bytes`,
    });
  }

  const names = f.inputs.map((i) => i.name.trim()).filter(Boolean);
  if (new Set(names).size !== names.length) {
    errors.push({ path: "input_schema", message: "duplicate input names" });
  }
  for (const n of names) {
    if (!/^[a-z_][a-z0-9_]*$/i.test(n)) {
      errors.push({
        path: `input_schema.properties.${n}`,
        message: "input names use letters, digits, underscore",
      });
    }
  }

  if (f.engine === "pgflow" && !f.flowSlug.trim()) {
    errors.push({ path: "flow_slug", message: "flow slug required for pgflow" });
  }

  if (f.declared && f.kind === "db_event") {
    const obj = TRIGGER_OBJECTS.find((o) => o.object === f.object);
    if (!obj) {
      errors.push({ path: "event.object", message: `unknown object ${f.object}` });
    } else {
      if (!trigger?.event?.ops.length) {
        errors.push({ path: "event.ops", message: "pick at least one op" });
      }
      const known = new Set(obj.columns.map((c) => c.name));
      for (const [group, rows] of [
        ["match", f.match],
        ["exclude", f.exclude],
      ] as const) {
        rows.forEach((r, i) => {
          if (!r.col.trim()) return;
          if (!known.has(r.col.trim())) {
            errors.push({
              path: `${group}[${i}].col`,
              message: `unknown column ${r.col}`,
            });
          }
        });
      }
    }
    if (!f.dedupeKey.trim()) {
      errors.push({ path: "dedupe_key", message: "dedupe key required" });
    }
  }
  return errors;
}

/* ------------------------------------------------------------------ *
 * Callable-via snippets
 * ------------------------------------------------------------------ */

export function sampleInput(f: TriggerForm): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const i of f.inputs) {
    const name = i.name.trim();
    if (!name) continue;
    if (i.type === "uuid") out[name] = "00000000-0000-4000-8000-000000000000";
    else if (i.type === "date-time") out[name] = "2026-01-01T00:00:00Z";
    else if (i.type === "number") out[name] = 0;
    else if (i.type === "boolean") out[name] = false;
    else out[name] = `<${name}>`;
  }
  return out;
}

export function triggerPath(slug: string): string {
  return `/cockpit/api/workflows/${slug || "<slug>"}/trigger`;
}

export function curlSnippet(slug: string, f: TriggerForm, origin: string): string {
  const body = JSON.stringify({ input: sampleInput(f) });
  return (
    `curl -X POST '${origin}${triggerPath(slug)}' \\\n` +
    `  -H 'Content-Type: application/json' \\\n` +
    `  -H 'Cookie: <cockpit session>' \\\n` +
    `  -d '${body}'`
  );
}

export function mcpSnippet(slug: string, f: TriggerForm): string {
  return `workflow_trigger { template: "${slug || "<slug>"}", input: ${JSON.stringify(sampleInput(f))} }`;
}

export type CallableDoors = { db: boolean; api: boolean; mcp: boolean };

/** Derived, never toggled: manual templates are API + MCP only. */
export function callableDoors(f: TriggerForm): CallableDoors {
  const valid = f.declared || f.inputs.some((i) => i.name.trim());
  return {
    db: f.declared && f.kind === "db_event",
    api: valid,
    mcp: valid,
  };
}

/** Row used by Recent triggers. */
export type TriggerEventRow = {
  id: string;
  trigger_source: string;
  object: string | null;
  op: string | null;
  row_id: string | null;
  dedupe_key: string | null;
  status: string;
  skip_reason: string | null;
  run_id: string | null;
  error: string | null;
  attempts: number | null;
  created_at: string;
};

export type DryRunResult = {
  matched: boolean;
  reason: string | null;
  resolved_input: Record<string, unknown> | null;
};

/* ------------------------------------------------------------------ *
 * Phase B (T#######) — trigger registry surface: RPC result types +
 * pure route helpers. Server session/workspace plumbing lives in
 * lib/workflowTriggerServer.ts.
 * ------------------------------------------------------------------ */

export type RegistryActionKind =
  | "start_workflow"
  | "approval_create"
  | "task_create"
  | "notify";

export type RegistryMode = "shadow_match" | "live";

export type RegistryObjectColumn = { name: string; type: string; matchable: boolean };

export type RegistryObject = {
  object: string;
  ops: EventOp[];
  hook_enabled: boolean;
  columns: RegistryObjectColumn[];
  virtual_cols?: string[];
};

export type RegistryEventCounts = {
  started?: number;
  shadow_match?: number;
  skipped?: number;
  failed?: number;
};

export type RegistryTrigger = {
  template_id: string;
  slug: string;
  name: string;
  object: string | null;
  ops: EventOp[] | null;
  action_kind: RegistryActionKind | null;
  enabled: boolean;
  status: string | null;
  trigger_mode: RegistryMode | "off" | null;
  trigger: unknown;
  event_counts?: RegistryEventCounts;
  last_event_at: string | null;
  desk?: { project_id: string | null; name: string | null } | null;
  last_toggle?: TriggerToggleSummary | null;
};

export type ToggleState = {
  enabled?: boolean | null;
  trigger_mode?: string | null;
  status?: string | null;
};

export type TriggerToggleSummary = {
  at: string;
  via: string | null;
  actor_user_id: string | null;
  actor_runtime_id: string | null;
  actor_runtime_name: string | null;
  before: ToggleState | null;
  after: ToggleState | null;
  note: string | null;
};

export type TriggerToggle = TriggerToggleSummary & {
  id: string;
  template_id: string;
  slug: string | null;
};

/** "off → on" / "mode shadow_match → live" (both when both changed). */
export function describeToggle(t: {
  before?: ToggleState | null;
  after?: ToggleState | null;
}): string {
  const b = t.before ?? {};
  const a = t.after ?? {};
  const parts: string[] = [];
  if (b.enabled !== a.enabled && (b.enabled != null || a.enabled != null)) {
    const f = (v: boolean | null | undefined) => (v == null ? "?" : v ? "on" : "off");
    parts.push(`${f(b.enabled)} → ${f(a.enabled)}`);
  }
  if (b.trigger_mode !== a.trigger_mode && (b.trigger_mode != null || a.trigger_mode != null)) {
    parts.push(`mode ${b.trigger_mode ?? "?"} → ${a.trigger_mode ?? "?"}`);
  }
  return parts.join("; ") || "no change";
}

/** Who made a toggle: runtime name, else short user id, else "SQL" (via sql, no actor), else "unknown". */
export function toggleActor(t: {
  via?: string | null;
  actor_user_id?: string | null;
  actor_runtime_id?: string | null;
  actor_runtime_name?: string | null;
}): string {
  if (t.actor_runtime_name) return t.actor_runtime_name;
  if (t.actor_runtime_id) return t.actor_runtime_id.slice(0, 8);
  if (t.actor_user_id) return "the operator";
  if (t.via === "sql") return "SQL";
  return "unknown";
}

/** "Off by the operator via cockpit" style label for the list's Last change column (time added by caller). */
export function lastChangeLabel(t: TriggerToggleSummary | null | undefined): string | null {
  if (!t) return null;
  const a = t.after ?? {};
  const b = t.before ?? {};
  let verb: string;
  if (a.enabled !== b.enabled && a.enabled != null) verb = a.enabled ? "On" : "Off";
  else if (a.trigger_mode !== b.trigger_mode && a.trigger_mode) verb = `Mode ${a.trigger_mode}`;
  else verb = "Changed";
  return `${verb} by ${toggleActor(t)}${t.via ? ` via ${t.via}` : ""}`;
}

export type TriggerTestResult = {
  ok?: boolean;
  matched: boolean;
  reason: string | null;
  rendered_input: unknown;
  dedupe_key: string | null;
  action: unknown;
  would_skip_ld_general?: boolean;
};

const REG_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isTemplateId(id: string | null | undefined): boolean {
  return !!id && REG_UUID_RE.test(id.trim());
}

/** Map an RPC `{ok:false,error}` text to an HTTP status. Server text is surfaced as-is. */
export function registryFailStatus(error: string | undefined | null): number {
  if (!error) return 400;
  if (/not[_ ]found/i.test(error)) return 404;
  if (/not[_ ](authorized|member)|forbidden/i.test(error)) return 403;
  return 400;
}

export function isRegistryMode(m: unknown): m is RegistryMode {
  return m === "shadow_match" || m === "live";
}

/** Total events in the 24h window the RPC reports (all statuses). */
export function totalEvents(c: RegistryEventCounts | undefined): number {
  if (!c) return 0;
  return (c.started ?? 0) + (c.shadow_match ?? 0) + (c.skipped ?? 0) + (c.failed ?? 0);
}
