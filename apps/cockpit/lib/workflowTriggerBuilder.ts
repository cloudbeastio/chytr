/**
 * Phase B (T#######) trigger builder — form state <-> trigger JSON (v1 DSL):
 * {version:1, kind:'db_event', event, match, exclude, dedupe_key, input_map,
 *  exclude_ld_general, action:{kind, params}}.
 *
 * Pure: no React, no runtime imports (node test runner loads this directly;
 * `import type` is erased). The DB validator is authoritative.
 */
import type { TriggerOp } from "./workflowTrigger";

export type BuilderActionKind =
  | "start_workflow"
  | "approval_create"
  | "task_create"
  | "notify";

export const ACTION_KINDS: { id: BuilderActionKind; label: string }[] = [
  { id: "approval_create", label: "Create approval" },
  { id: "task_create", label: "Create task" },
  { id: "notify", label: "Notify" },
  { id: "start_workflow", label: "Start workflow" },
];

export const APPROVAL_ITEM_TYPES = [
  "project_create",
  "account_create",
  "contact_create",
  "deal_create",
  "campaign_create",
  "other",
];

export const PRIORITIES = ["low", "medium", "high"] as const;
/** tasks.priority is an integer 1 (highest) .. 5. */
const PRIORITY_TO_NUM: Record<string, number> = { low: 4, medium: 3, high: 2 };
function numToPriority(n: unknown): string {
  const v = Number(n);
  return v <= 2 ? "high" : v >= 4 ? "low" : "medium";
}

/** Advanced approval_create params (metadata / irac / on_approve) as a JSON object string. */
export function parseExtra(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** value = col op value; changed = field changed; changed_to = changed AND new value; changed_from = old value. */
export type ConditionKind = "value" | "changed" | "changed_to" | "changed_from";

export type ConditionRow = {
  kind: ConditionKind;
  col: string;
  op: TriggerOp;
  value: string;
};

export type ActionParams = {
  // start_workflow
  template: string;
  // approval_create (extra = JSON object merged into params: metadata / irac / on_approve)
  extra: string;
  item_type: string;
  title: string;
  summary: string;
  // task_create
  description: string;
  due_in_days: string;
  priority: string;
  // notify
  body: string;
};

export type BuilderForm = {
  id: string | null; // template uuid when editing
  slug: string;
  name: string;
  object: string;
  ops: { insert: boolean; update: boolean };
  watchColumns: string[];
  conditions: ConditionRow[];
  dedupeKey: string;
  excludeLdGeneral: boolean;
  actionKind: BuilderActionKind;
  params: ActionParams;
};

export type ColumnInfo = { name: string; type: string; matchable: boolean };

export const MAX_CONDITIONS = 20;

export function emptyParams(): ActionParams {
  return {
    template: "",
    extra: "",
    item_type: "project_create",
    title: "",
    summary: "",
    description: "",
    due_in_days: "",
    priority: "medium",
    body: "",
  };
}

export function emptyBuilderForm(object = ""): BuilderForm {
  return {
    id: null,
    slug: "",
    name: "",
    object,
    ops: { insert: false, update: true },
    watchColumns: [],
    conditions: [],
    dedupeKey: "",
    excludeLdGeneral: false,
    actionKind: "approval_create",
    params: emptyParams(),
  };
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/** `{{col}}` helper chip text. */
export function chipToken(col: string, old = false): string {
  return old ? `{{old.${col}}}` : `{{${col}}}`;
}

/** Default dedupe key: `<object>-<slug> {{id}}` (one action per row). */
export function defaultDedupeKey(slug: string): string {
  return `${slug || "trg"} {{id}}`;
}

const LIST_OPS: TriggerOp[] = ["in", "nin", "matches_any"];
const NUMERIC_OPS: TriggerOp[] = ["gte", "lte", "within_days"];
const NO_VALUE_OPS: TriggerOp[] = ["is_null", "not_null"];

function coerce(col: string, op: TriggerOp, raw: string, cols: ColumnInfo[]): unknown {
  if (NO_VALUE_OPS.includes(op)) return undefined;
  if (NUMERIC_OPS.includes(op)) {
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  }
  const type = cols.find((c) => c.name === col)?.type ?? "text";
  const one = (s: string): unknown => {
    const t = s.trim();
    if (type === "boolean") return t.toLowerCase() === "true";
    if (type === "number" || type === "integer" || type === "numeric") {
      const n = Number(t);
      return Number.isFinite(n) ? n : t;
    }
    return t;
  };
  if (LIST_OPS.includes(op)) {
    return raw
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map(one);
  }
  return one(raw);
}

type Pred = { col: string; op: string; value?: unknown };

/** One condition row -> 1..2 DSL predicates (all AND-ed). */
export function conditionToPredicates(row: ConditionRow, cols: ColumnInfo[]): Pred[] {
  const col = row.col.trim();
  if (!col) return [];
  if (row.kind === "changed") {
    return [{ col, op: "changed" }];
  }
  if (row.kind === "changed_from") {
    const p: Pred = { col: `old.${col}`, op: row.op };
    const v = coerce(col, row.op, row.value, cols);
    if (v !== undefined) p.value = v;
    return [p];
  }
  const p: Pred = { col, op: row.op };
  const v = coerce(col, row.op, row.value, cols);
  if (v !== undefined) p.value = v;
  if (row.kind === "changed_to") {
    return [{ col, op: "changed" }, p];
  }
  return [p];
}

function actionParams(f: BuilderForm): Record<string, unknown> {
  const p = f.params;
  switch (f.actionKind) {
    case "start_workflow":
      return {};
    case "approval_create":
      return { item_type: p.item_type, title: p.title, summary: p.summary, ...parseExtra(p.extra) };
    case "task_create": {
      const out: Record<string, unknown> = {
        title: p.title,
        description: p.description,
        priority: PRIORITY_TO_NUM[p.priority] ?? 3,
      };
      if (p.due_in_days.trim() !== "") {
        const n = Number(p.due_in_days);
        if (Number.isFinite(n)) out.due_in_days = n;
      }
      return out;
    }
    case "notify":
      return { title: p.title, body: p.body };
  }
}

export type TriggerV1 = {
  version: 1;
  kind: "db_event";
  event: { object: string; ops: string[]; watch_columns?: string[] };
  match?: { all: Pred[] };
  dedupe_key: string;
  exclude_ld_general?: boolean;
  action: { kind: BuilderActionKind; params: Record<string, unknown> };
};

export function builderToTrigger(f: BuilderForm, cols: ColumnInfo[]): TriggerV1 {
  const ops = (["insert", "update"] as const).filter((o) => f.ops[o]);
  const trigger: TriggerV1 = {
    version: 1,
    kind: "db_event",
    event: {
      object: f.object,
      ops,
      ...(f.watchColumns.length ? { watch_columns: f.watchColumns } : {}),
    },
    dedupe_key: f.dedupeKey.trim(),
    action: { kind: f.actionKind, params: actionParams(f) },
  };
  const preds = f.conditions.flatMap((c) => conditionToPredicates(c, cols));
  if (preds.length) trigger.match = { all: preds };
  if (f.excludeLdGeneral) trigger.exclude_ld_general = true;
  return trigger;
}

function predsToConditions(preds: Pred[]): ConditionRow[] {
  const rows: ConditionRow[] = [];
  for (let i = 0; i < preds.length; i++) {
    const p = preds[i];
    const col = String(p.col ?? "");
    const fmt = (v: unknown) =>
      v === undefined || v === null ? "" : Array.isArray(v) ? v.join(", ") : String(v);
    if (p.op === "changed") {
      const next = preds[i + 1];
      if (next && next.col === col && next.op !== "changed") {
        rows.push({
          kind: "changed_to",
          col,
          op: next.op as TriggerOp,
          value: fmt(next.value),
        });
        i++;
      } else {
        rows.push({ kind: "changed", col, op: "eq", value: "" });
      }
      continue;
    }
    if (col.startsWith("old.")) {
      rows.push({
        kind: "changed_from",
        col: col.slice(4),
        op: p.op as TriggerOp,
        value: fmt(p.value),
      });
      continue;
    }
    rows.push({ kind: "value", col, op: p.op as TriggerOp, value: fmt(p.value) });
  }
  return rows;
}

/** Persisted template row `{id, slug, name, trigger}` -> form state. */
export function triggerToBuilder(
  tpl: { id?: string | null; slug: string; name: string },
  trigger: unknown,
): BuilderForm {
  const t = (trigger ?? {}) as Partial<TriggerV1> & Record<string, unknown>;
  const f = emptyBuilderForm(t.event?.object ?? "");
  f.id = tpl.id ?? null;
  f.slug = tpl.slug;
  f.name = tpl.name;
  f.ops = {
    insert: t.event?.ops?.includes("insert") ?? false,
    update: t.event?.ops?.includes("update") ?? false,
  };
  f.watchColumns = t.event?.watch_columns ?? [];
  f.conditions = predsToConditions(t.match?.all ?? []);
  f.dedupeKey = typeof t.dedupe_key === "string" ? t.dedupe_key : "";
  f.excludeLdGeneral = t.exclude_ld_general === true;
  if (t.action) {
    f.actionKind = t.action.kind;
    const p = (t.action.params ?? {}) as Record<string, unknown>;
    const s = (k: string) => (p[k] == null ? "" : String(p[k]));
    f.params = {
      ...emptyParams(),
      template: s("template"),
      item_type: s("item_type") || "project_create",
      title: s("title"),
      summary: s("summary"),
      description: s("description"),
      due_in_days: s("due_in_days"),
      priority: p.priority == null ? "medium" : numToPriority(p.priority),
      extra: ["metadata", "irac", "on_approve"].some((k) => p[k] != null)
        ? JSON.stringify(
            Object.fromEntries(["metadata", "irac", "on_approve"].filter((k) => p[k] != null).map((k) => [k, p[k]])),
            null,
            2,
          )
        : "",
      body: s("body"),
    };
  }
  return f;
}

export type BuilderError = { path: string; message: string };

export function validateBuilder(
  f: BuilderForm,
  objects: { object: string; ops: string[]; columns: ColumnInfo[] }[],
): BuilderError[] {
  const e: BuilderError[] = [];
  const obj = objects.find((o) => o.object === f.object);
  if (!f.name.trim()) e.push({ path: "name", message: "name required" });
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(f.slug)) {
    e.push({ path: "slug", message: "slug: lowercase letters, digits, - or _" });
  }
  if (!obj) e.push({ path: "object", message: "pick an object" });
  if (!f.ops.insert && !f.ops.update) {
    e.push({ path: "ops", message: "pick at least one op" });
  }
  if (obj) {
    for (const o of ["insert", "update"] as const) {
      if (f.ops[o] && !obj.ops.includes(o)) {
        e.push({ path: "ops", message: `${f.object} does not support ${o}` });
      }
    }
    const known = new Set(obj.columns.map((c) => c.name));
    f.conditions.forEach((c, i) => {
      if (!c.col.trim()) e.push({ path: `conditions[${i}]`, message: "pick a column" });
      else if (!known.has(c.col.trim())) {
        e.push({ path: `conditions[${i}]`, message: `unknown column ${c.col}` });
      }
    });
    for (const w of f.watchColumns) {
      if (!known.has(w)) e.push({ path: "watch_columns", message: `unknown column ${w}` });
    }
  }
  if (f.conditions.flatMap((c) => conditionToPredicates(c, obj?.columns ?? [])).length > MAX_CONDITIONS) {
    e.push({ path: "conditions", message: `at most ${MAX_CONDITIONS} predicates` });
  }
  if (!f.dedupeKey.trim()) e.push({ path: "dedupe_key", message: "dedupe key required" });
  const p = f.params;
  if (f.actionKind === "approval_create" && p.extra.trim()) {
    try {
      const v = JSON.parse(p.extra);
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not an object");
    } catch {
      e.push({ path: "action.extra", message: "advanced params must be a JSON object" });
    }
  }
  if (f.actionKind === "approval_create" && !p.title.trim()) {
    e.push({ path: "action.title", message: "title required" });
  }
  if (f.actionKind === "task_create") {
    if (!p.title.trim()) e.push({ path: "action.title", message: "title required" });
    if (p.due_in_days.trim() !== "" && !(Number(p.due_in_days) >= 0)) {
      e.push({ path: "action.due_in_days", message: "due in days must be a number >= 0" });
    }
  }
  if (f.actionKind === "notify" && !p.title.trim()) {
    e.push({ path: "action.title", message: "title required" });
  }
  return e;
}

/** Human-readable one-liner of what the trigger does, for the confirm dialog. */
export function describeAction(kind: string | null | undefined): string {
  switch (kind) {
    case "approval_create":
      return "create an approval card for every matching row";
    case "task_create":
      return "create a task for every matching row";
    case "notify":
      return "send a notification for every matching row";
    case "start_workflow":
      return "start a workflow run for every matching row";
    default:
      return "execute its action for every matching row";
  }
}

/** Parse the Test panel's optional `old` JSON textarea. */
export function parseOldJson(raw: string): { ok: true; value: Record<string, unknown> | null } | { ok: false; error: string } {
  const t = raw.trim();
  if (!t) return { ok: true, value: null };
  try {
    const v = JSON.parse(t);
    if (!v || typeof v !== "object" || Array.isArray(v)) {
      return { ok: false, error: "old must be a JSON object" };
    }
    return { ok: true, value: v as Record<string, unknown> };
  } catch {
    return { ok: false, error: "old is not valid JSON" };
  }
}
