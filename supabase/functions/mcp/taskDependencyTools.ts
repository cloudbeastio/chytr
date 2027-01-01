/**
 * MCP tools for task dependencies + parent (T#######). Wired into TOOLS via spread
 * in index.ts — this file is the SoT for these tools.
 *
 * task_dependency_set / _remove / _list — read/write public.task_dependencies,
 *   including the done-vs-merged gate flags. A task may have MANY predecessors.
 * task_update — full mutable-field update + entity links (T#######); also set/clear
 *   tasks.parent_task_id. due_date also has its own tool (task_set_due, T#######).
 * task_get — one task + readiness (unmet_deps / blocked_by / predecessor_stuck) +
 *   its dependency edges + parent + work_items[] (T#######, see taskWorkItems.ts).
 *
 * Every task reference accepts a uuid OR a short_id (T#######). Cycles are rejected
 * by DB triggers (trg_task_dependencies_no_cycle, trg_tasks_no_parent_cycle).
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { dueDateArg } from "../_shared/dueDate.ts";
import {
  parseReviewerArgs, parseVerifierArgs, verifyReviewerExists, verifyVerifierExists,
} from "./taskVerifier.ts";
import {
  applyEntityLinks, getEntityLinks, parseEntityLinkArgs, planIsEmpty, verifyEntitiesExist,
} from "./taskEntityLinks.ts";
import { reservedTaskMetadataKeys } from "./taskMetadataGuard.ts";
import { shapeTaskWorkItems } from "./taskWorkItems.ts";

export type TaskDependencyToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
  /** T#######: declared actor runtime, validated against ops.agent_runtimes by the dispatcher. */
  actorRuntimeId?: string | null;
  /** T#######: declared | header | session | work_item (null when no runtime). */
  actorSource?: string | null;
};

export type TaskDependencyToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: TaskDependencyToolCtx) => Promise<unknown>;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHORT_RE = /^T\d{7}$/i;

function ownerOf(ctx: TaskDependencyToolCtx): string | null {
  return ctx.patOwnerUserId ?? ctx.authUserId;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** Resolve a uuid or short_id to a task uuid, scoped to the caller's owner. */
export async function resolveTaskId(
  ctx: TaskDependencyToolCtx,
  ref: unknown,
  label: string,
): Promise<string> {
  const raw = str(ref);
  if (!raw) throw new Error(`${label} is required`);
  const owner = ownerOf(ctx);
  let q = ctx.serviceSb.from("tasks").select("id");
  if (UUID_RE.test(raw)) q = q.eq("id", raw);
  else if (SHORT_RE.test(raw)) q = q.eq("short_id", raw.toUpperCase());
  else throw new Error(`${label} must be a task uuid or short_id (T#######)`);
  if (owner) q = q.eq("owner_user_id", owner);
  const { data, error } = await q.maybeSingle();
  if (error) throw error;
  if (!data) throw new Error(`${label} ${raw}: task not found`);
  return (data as { id: string }).id;
}

const TASK_REF = {
  type: "string",
  description: "Task uuid or short_id (e.g. T#######).",
};

export const TASK_DEPENDENCY_TOOLS: Record<string, TaskDependencyToolDef> = {
  task_dependency_set: {
    scopes: ["tasks:write"],
    description:
      "Create or update a dependency edge: `successor` is blocked until `predecessor` is done " +
      "(require_predecessor_done, default true) and its PRs are merged (require_predecessor_merged, " +
      "default true). A task can have many predecessors. Idempotent upsert on (predecessor, successor). " +
      "Self-loops and cycles are rejected by the database. Mirrors a `blocked_by` task link so legacy " +
      "readers stay consistent.",
    inputSchema: {
      type: "object",
      properties: {
        successor: { ...TASK_REF, description: "The task that waits (blocked task)." },
        predecessor: { ...TASK_REF, description: "The task that must finish first." },
        kind: { type: "string", default: "blocks" },
        require_predecessor_done: { type: "boolean", default: true },
        require_predecessor_merged: { type: "boolean", default: true },
        actor: { type: "string" },
      },
      required: ["successor", "predecessor"],
    },
    async run(ctx) {
      const successor = await resolveTaskId(ctx, ctx.args.successor, "successor");
      const predecessor = await resolveTaskId(ctx, ctx.args.predecessor, "predecessor");
      const { data, error } = await ctx.serviceSb.rpc("task_dependency_set", {
        p_successor_id: successor,
        p_predecessor_id: predecessor,
        p_kind: str(ctx.args.kind) || "blocks",
        p_require_predecessor_done: ctx.args.require_predecessor_done !== false,
        p_require_predecessor_merged: ctx.args.require_predecessor_merged !== false,
        p_actor: str(ctx.args.actor) || ownerOf(ctx),
      });
      if (error) throw error;
      return { ok: true, dependency: data };
    },
  },

  task_dependency_remove: {
    scopes: ["tasks:write"],
    description:
      "Delete the dependency edge predecessor -> successor (and its mirrored blocked_by link). " +
      "Returns removed:false if no such edge existed.",
    inputSchema: {
      type: "object",
      properties: {
        successor: TASK_REF,
        predecessor: TASK_REF,
        actor: { type: "string" },
      },
      required: ["successor", "predecessor"],
    },
    async run(ctx) {
      const successor = await resolveTaskId(ctx, ctx.args.successor, "successor");
      const predecessor = await resolveTaskId(ctx, ctx.args.predecessor, "predecessor");
      const { data, error } = await ctx.serviceSb.rpc("task_dependency_remove", {
        p_successor_id: successor,
        p_predecessor_id: predecessor,
        p_actor: str(ctx.args.actor) || ownerOf(ctx),
      });
      if (error) throw error;
      return { ok: true, ...(data as Record<string, unknown>) };
    },
  },

  task_dependency_list: {
    scopes: ["tasks:read"],
    description:
      "List a task's dependency edges in both directions: predecessors (what blocks it) and " +
      "successors (what it blocks), each with status and the done/merged gate flags.",
    inputSchema: {
      type: "object",
      properties: { task: TASK_REF },
      required: ["task"],
    },
    async run(ctx) {
      const id = await resolveTaskId(ctx, ctx.args.task, "task");
      const { data, error } = await ctx.serviceSb.rpc("task_dependency_list", { p_task_id: id });
      if (error) throw error;
      return { ok: true, ...(data as Record<string, unknown>) };
    },
  },

  task_update: {
    scopes: ["tasks:write"],
    description:
      "Update mutable task fields (T#######). Only keys you pass change; omitted keys are untouched. " +
      "Fields: title, description, priority (1-5), due_date (YYYY-MM-DD = end of that day in the Cockpit time zone, or ISO-8601; null clears), " +
      "hidden_until, project_id, metadata (SHALLOW-MERGED into existing metadata; a null value deletes that key; promotion / dependency_park / start_authority_park are refused), " +
      "parent_task_id (uuid/short_id; null/\"\" clears; loops rejected by the DB), and entity links: " +
      "account_id / deal_id / campaign_id (single; null clears) and contact_ids (replaces the contact set; [] clears), " +
      "or the generic related_entities [{entity_type, entity_id}] array. " +
      "verifier / reviewer ({type: agent_runtime|user, id} or *_type+*_id; null clears) set who verifies / reviews the task (T#######, T#######). Links are verified to exist, written to " +
      "task_links (shown on the task in Cockpit, filterable via task_list) and the change is appended to " +
      "metadata.field_updates (actor + timestamp + before/after) for provenance. " +
      "NOT here by design: status (use task_start/task_escalate/task_request_close/...), human_approval_to_close, " +
      "and assignee (use task_reassign — it needs a handoff note and the tasks:reassign scope). " +
      "Never creates, merges or renames entities.",
    inputSchema: {
      type: "object",
      properties: {
        task: TASK_REF,
        title: { type: "string" },
        description: { type: ["string", "null"] },
        priority: { type: "integer", minimum: 1, maximum: 5 },
        due_date: { type: ["string", "null"], description: "YYYY-MM-DD (end of that day in the Cockpit time zone) or ISO-8601; null clears." },
        hidden_until: { type: ["string", "null"], description: "YYYY-MM-DD or ISO-8601; null clears." },
        project_id: { type: "string", description: "Move the task to this project (uuid)." },
        metadata: { type: "object", description: "Shallow-merged into tasks.metadata; null value deletes the key." },
        parent_task_id: {
          type: ["string", "null"],
          description: "Parent task uuid/short_id; null or \"\" clears the parent.",
        },
        account_id: { type: ["string", "null"], description: "Linked account uuid; null clears." },
        deal_id: { type: ["string", "null"], description: "Linked deal uuid; null clears." },
        campaign_id: { type: ["string", "null"], description: "Linked campaign uuid; null clears." },
        contact_ids: { type: ["array", "null"], items: { type: "string" }, description: "Replaces the linked contact set; [] clears." },
        related_entities: {
          type: "array",
          description: "Generic form: [{entity_type: account|contact|deal|campaign, entity_id}]. Typed fields win on conflict.",
          items: { type: "object", properties: { entity_type: { type: "string" }, entity_id: { type: "string" } } },
        },
        verifier: {
          type: ["object", "null"],
          description: "Task verifier {type: agent_runtime|user, id: uuid}; null clears. Alternative: verifier_type + verifier_id.",
          properties: { type: { type: "string", enum: ["agent_runtime", "user"] }, id: { type: "string" } },
        },
        verifier_type: { type: ["string", "null"], enum: ["agent_runtime", "user", null] },
        verifier_id: { type: ["string", "null"] },
        reviewer: {
          type: ["object", "null"],
          description: "Task reviewer {type: agent_runtime|user, id: uuid}; null clears. Alternative: reviewer_type + reviewer_id (T#######).",
          properties: { type: { type: "string", enum: ["agent_runtime", "user"] }, id: { type: "string" } },
        },
        reviewer_type: { type: ["string", "null"], enum: ["agent_runtime", "user", null] },
        reviewer_id: { type: ["string", "null"] },
        actor: { type: "string" },
      },
      required: ["task"],
    },
    async run(ctx) {
      const id = await resolveTaskId(ctx, ctx.args.task, "task");
      const a = ctx.args;
      const actor = str(a.actor) || ctx.actorRuntimeId || ownerOf(ctx) || "agent";
      const actorRuntimeId = ctx.actorRuntimeId ?? null;
      for (const forbidden of ["status", "human_approval_to_close", "assignee_id", "assignee_type"]) {
        if (forbidden in a) {
          return { ok: false, error: "field_not_allowed", detail: `${forbidden} cannot be set via task_update (see tool description)` };
        }
      }
      const linkPlan = parseEntityLinkArgs(a);
      const direct = ["title", "description", "priority", "due_date", "hidden_until", "project_id", "metadata", "parent_task_id"];
      const verifierPlan = parseVerifierArgs(a);
      const reviewerPlan = parseReviewerArgs(a);
      if (planIsEmpty(linkPlan) && verifierPlan === undefined && reviewerPlan === undefined && !direct.some((k) => k in a)) {
        return { ok: false, error: "no_fields", detail: "nothing to update — pass at least one field" };
      }
      await verifyEntitiesExist(ctx.serviceSb, linkPlan);
      await verifyVerifierExists(ctx.serviceSb, verifierPlan);
      await verifyReviewerExists(ctx.serviceSb, reviewerPlan);

      const { data: cur, error: curErr } = await ctx.serviceSb
        .from("tasks")
        .select("title, description, priority, due_date, hidden_until, project_id, metadata, verifier_type, verifier_id, reviewer_type, reviewer_id")
        .eq("id", id).single();
      if (curErr) throw curErr;
      const before = cur as Record<string, unknown>;
      const patch: Record<string, unknown> = {};
      const changes: Record<string, { before: unknown; after: unknown }> = {};
      const set = (k: string, v: unknown) => { patch[k] = v; changes[k] = { before: before[k] ?? null, after: v }; };

      if ("title" in a) {
        const t = str(a.title);
        if (!t) throw new Error("title cannot be empty");
        set("title", t);
      }
      if ("description" in a) set("description", a.description === null ? null : String(a.description));
      if ("priority" in a) {
        const p = Number(a.priority);
        if (!Number.isInteger(p) || p < 1 || p > 5) throw new Error("priority must be an integer 1-5");
        set("priority", p);
      }
      if ("due_date" in a) set("due_date", (await dueDateArg(ctx.serviceSb, a.due_date)) ?? null);
      if ("hidden_until" in a) {
        const raw = a.hidden_until === null ? "" : String(a.hidden_until).trim();
        if (!raw) set("hidden_until", null);
        else {
          const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T12:00:00.000Z`) : new Date(raw);
          if (Number.isNaN(d.getTime())) throw new Error("hidden_until must be YYYY-MM-DD or an ISO-8601 timestamp");
          set("hidden_until", d.toISOString());
        }
      }
      if ("project_id" in a) {
        const pid = str(a.project_id);
        if (!UUID_RE.test(pid)) throw new Error("project_id must be a uuid");
        set("project_id", pid);
      }
      if (verifierPlan !== undefined) {
        patch.verifier_type = verifierPlan.verifier_type;
        patch.verifier_id = verifierPlan.verifier_id;
        changes.verifier = {
          before: before.verifier_id ? { type: before.verifier_type, id: before.verifier_id } : null,
          after: verifierPlan.verifier_id ? { type: verifierPlan.verifier_type, id: verifierPlan.verifier_id } : null,
        };
      }
      if (reviewerPlan !== undefined) {
        patch.reviewer_type = reviewerPlan.reviewer_type;
        patch.reviewer_id = reviewerPlan.reviewer_id;
        changes.reviewer = {
          before: before.reviewer_id ? { type: before.reviewer_type, id: before.reviewer_id } : null,
          after: reviewerPlan.reviewer_id ? { type: reviewerPlan.reviewer_type, id: reviewerPlan.reviewer_id } : null,
        };
      }
      const baseMeta = (before.metadata ?? {}) as Record<string, unknown>;
      let nextMeta = { ...baseMeta };
      if ("metadata" in a) {
        if (a.metadata === null || typeof a.metadata !== "object" || Array.isArray(a.metadata)) {
          throw new Error("metadata must be an object");
        }
        const reserved = reservedTaskMetadataKeys(a.metadata);
        if (reserved.length) {
          return { ok: false, error: "reserved_metadata_key", detail: `metadata key(s) written only by Cockpit: ${reserved.join(", ")}. To ask for a start approval use task_request_promote.` };
        }
        for (const [k, v] of Object.entries(a.metadata as Record<string, unknown>)) {
          if (v === null) delete nextMeta[k]; else nextMeta[k] = v;
        }
        changes.metadata = { before: Object.keys(a.metadata as object), after: "merged" };
      }

      let linkChanges: Record<string, unknown> = {};
      if (!planIsEmpty(linkPlan)) linkChanges = await applyEntityLinks(ctx.serviceSb, id, linkPlan);

      let parentResult: unknown = undefined;
      if ("parent_task_id" in a) {
        const rawParent = a.parent_task_id;
        const parentId = rawParent === null || str(rawParent) === ""
          ? null
          : await resolveTaskId(ctx, rawParent, "parent_task_id");
        const { data, error } = await ctx.serviceSb.rpc("task_set_parent", {
          p_task_id: id, p_parent_task_id: parentId, p_actor: actor,
        });
        if (error) throw error;
        parentResult = data;
      }

      const touched = Object.keys(changes).length > 0 || Object.keys(linkChanges).length > 0 || parentResult !== undefined;
      if (touched) {
        const log = Array.isArray(baseMeta.field_updates) ? (baseMeta.field_updates as unknown[]) : [];
        const entry = {
          at: new Date().toISOString(),
          actor,
          actor_runtime_id: actorRuntimeId,
          actor_source: actorRuntimeId ? (ctx.actorSource ?? "declared") : null,
          fields: changes,
          ...(Object.keys(linkChanges).length ? { links: linkChanges } : {}),
          ...(parentResult !== undefined ? { parent: parentResult } : {}),
        };
        nextMeta = { ...nextMeta, field_updates: [...log.slice(-49), entry] };
        patch.metadata = nextMeta;
        patch.updated_at = new Date().toISOString();
        patch.updated_by = actorRuntimeId ?? actor;
        const { error } = await ctx.serviceSb.from("tasks").update(patch).eq("id", id);
        if (error) throw error;
      }
      const { data: task, error: tErr } = await ctx.serviceSb.from("tasks").select("*").eq("id", id).single();
      if (tErr) throw tErr;
      return { ok: true, task, links: await getEntityLinks(ctx.serviceSb, id), changed: { fields: changes, links: linkChanges } };
    },
  },

  task_get: {
    scopes: ["tasks:read"],
    description:
      "Get one task by uuid or short_id with readiness (unmet_deps, blocked_by[], orphaned, " +
      "predecessor_stuck), its dependency edges (predecessors/successors with done/merged flags), " +
      "its parent, and work_items[] (T#######): every work item on the task and its escalation " +
      "subtasks, newest first — id, short_id, role (build|qa|review|escalation), runtime_id + " +
      "runtime_name, status, claimed_at/ended_at, session_url, session_kind, prs[] {repo, number, " +
      "url, role, state}.",
    inputSchema: {
      type: "object",
      properties: { task: TASK_REF },
      required: ["task"],
    },
    async run(ctx) {
      const id = await resolveTaskId(ctx, ctx.args.task, "task");
      const { data: task, error } = await ctx.serviceSb.from("tasks").select("*").eq("id", id).single();
      if (error) throw error;
      const [
        { data: deps, error: depErr },
        { data: ready, error: readyErr },
        { data: wis, error: wiErr },
      ] = await Promise.all([
        ctx.serviceSb.rpc("task_dependency_list", { p_task_id: id }),
        ctx.serviceSb.rpc("task_readiness_get", { p_task_ids: [id] }),
        // T#######: ops.work_items + ops.work_item_prs via one SECURITY DEFINER read.
        ctx.serviceSb.rpc("task_work_items", { p_task_id: id }),
      ]);
      if (depErr) throw depErr;
      if (readyErr) throw readyErr;
      if (wiErr) throw wiErr;
      let parent: unknown = null;
      const parentId = (task as { parent_task_id: string | null }).parent_task_id;
      if (parentId) {
        const { data: p } = await ctx.serviceSb
          .from("tasks")
          .select("id, short_id, title, status")
          .eq("id", parentId)
          .maybeSingle();
        parent = p ?? null;
      }
      return {
        ok: true,
        task,
        readiness: (ready as Record<string, unknown>[] | null)?.[0] ?? null,
        dependencies: deps,
        parent,
        work_items: shapeTaskWorkItems(wis),
        links: await getEntityLinks(ctx.serviceSb, id),
      };
    },
  },
};
