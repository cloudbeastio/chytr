/**
 * T####### batch 1 — response wrappers applied to existing tools in index.ts.
 *
 * #7 approval attribution. approval_create stamps approvals.actor_runtime_id (T#######), but
 *    every other path that mints a card did not: on prod 2026-12-01, 0 of 75 task_promote and
 *    0 of 72 task_close_ack cards from the last 14 days carried a runtime, so Cockpit showed them
 *    all as "the operator (no runtime)". The cards are inserted inside SQL (task_request_promote,
 *    task_request_close, work_item_checkin, task_review_verdict) which never sees the declared
 *    runtime. withApprovalStamp walks the tool's result for the approval ids it returned and
 *    stamps the validated runtime with the service client — the same mechanism approval_create
 *    uses. Guarded so it never re-attributes someone else's card: only rows with
 *    actor_runtime_id IS NULL created in the last 10 minutes (an idempotent call that returns
 *    an older existing card leaves it alone).
 *
 * #8 compact responses. task_pickup / task_update returned 50–65K chars, mostly the task's
 *    metadata.field_updates history echoed back. withCompact replaces every
 *    metadata.field_updates array in the result with metadata.field_updates_count, and for
 *    task_pickup keeps the newest PROJECT_COMMENTS_COMPACT project comments (the task's own
 *    comments are never trimmed — handoff instructions live there). verbose=true returns the
 *    untouched payload.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

type AnyCtx = {
  args: Record<string, unknown>;
  serviceSb: SupabaseClient;
  actorRuntimeId?: string | null;
};
type AnyDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: AnyCtx) => Promise<unknown>;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const STAMP_WINDOW_MS = 10 * 60 * 1000;
export const PROJECT_COMMENTS_COMPACT = 20;

/**
 * Approval ids a tool result names. Pure (unit-tested). Collects any `approval_id` /
 * `close_ack_id` string, and the `id` of any object found under an `approval` / `approvals`
 * key (object or array). Bounded depth so a pathological payload can't blow the stack.
 */
export function collectApprovalIds(value: unknown, depth = 0, out: Set<string> = new Set()): Set<string> {
  if (depth > 8 || value === null || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    for (const v of value) collectApprovalIds(v, depth + 1, out);
    return out;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if ((k === "approval_id" || k === "close_ack_id") && typeof v === "string" && UUID_RE.test(v)) out.add(v.toLowerCase());
    if (k === "approval" || k === "approvals") {
      for (const a of Array.isArray(v) ? v : [v]) {
        const id = a && typeof a === "object" ? (a as { id?: unknown }).id : undefined;
        if (typeof id === "string" && UUID_RE.test(id)) out.add(id.toLowerCase());
      }
    }
    collectApprovalIds(v, depth + 1, out);
  }
  return out;
}

export function withApprovalStamp<T extends AnyDef>(def: T): T {
  return {
    ...def,
    async run(ctx: AnyCtx) {
      const result = await def.run(ctx);
      const rid = ctx.actorRuntimeId;
      if (!rid) return result;
      const ids = [...collectApprovalIds(result)];
      if (!ids.length) return result;
      try {
        const since = new Date(Date.now() - STAMP_WINDOW_MS).toISOString();
        const { error } = await ctx.serviceSb.from("approvals")
          .update({ actor_runtime_id: rid })
          .in("id", ids)
          .is("actor_runtime_id", null)
          .gte("created_at", since);
        if (error) console.error("[mcp] approval actor stamp", error.message);
      } catch (e) {
        // Attribution is best-effort: never fail the write the caller already made.
        console.error("[mcp] approval actor stamp", (e as Error)?.message ?? e);
      }
      return result;
    },
  };
}

/**
 * Strip metadata.field_updates (→ field_updates_count) everywhere in a result. Pure, returns a
 * new value; the input is not mutated. Exported for tests.
 */
export function compactValue(value: unknown, depth = 0): unknown {
  if (depth > 10 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => compactValue(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === "metadata" && v && typeof v === "object" && !Array.isArray(v)) {
      const m = { ...(v as Record<string, unknown>) };
      if (Array.isArray(m.field_updates)) {
        m.field_updates_count = m.field_updates.length;
        delete m.field_updates;
      }
      out[k] = compactValue(m, depth + 1);
    } else {
      out[k] = compactValue(v, depth + 1);
    }
  }
  return out;
}

/** task_pickup only: keep the newest N project comments (oldest-first order preserved). */
export function trimProjectComments(value: unknown, keep = PROJECT_COMMENTS_COMPACT): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const v = value as Record<string, unknown>;
  const pc = v.project_comments;
  if (!Array.isArray(pc) || pc.length <= keep) return value;
  return {
    ...v,
    project_comments: pc.slice(pc.length - keep),
    project_comments_truncated: { shown: keep, total: pc.length, hint: "verbose=true returns every project comment" },
  };
}

const VERBOSE_PROP = {
  verbose: {
    type: "boolean",
    description:
      "T#######: default false = compact (metadata.field_updates replaced by field_updates_count" +
      "; task_pickup also keeps only the newest 20 project comments). true = the full payload.",
  },
};

export function withCompact<T extends AnyDef>(def: T, opts: { trimProjectComments?: boolean } = {}): T {
  const schema = def.inputSchema as { properties?: Record<string, unknown> };
  return {
    ...def,
    description: `${def.description} Compact by default (T#######): pass verbose=true for metadata.field_updates.`,
    inputSchema: { ...def.inputSchema, properties: { ...(schema.properties ?? {}), ...VERBOSE_PROP } },
    async run(ctx: AnyCtx) {
      const result = await def.run(ctx);
      if (ctx.args.verbose === true) return result;
      const compact = compactValue(result);
      return opts.trimProjectComments ? trimProjectComments(compact) : compact;
    },
  };
}
