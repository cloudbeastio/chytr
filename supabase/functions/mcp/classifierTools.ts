/**
 * MCP tools for classifier flows and question sets (T#######).
 *
 * Writes go through public.classifier_* RPCs (permission-set gate). PAT
 * callers are service_role, so the tool passes p_token_may_write from the
 * token scopes the edge already checked. OAuth callers use their user JWT;
 * the RPC ignores p_token_may_write and reads user_has_scope / app admin
 * bypass. Question sets are immutable — create appends a version.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

export type ClassifierToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  sb: SupabaseClient;
  scopes: string[];
};

export type ClassifierToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: ClassifierToolCtx) => Promise<unknown>;
};

const QUESTION_SCHEMA = {
    type: "object",
    description:
      "Map of question_key to { type: choice|score|bool, instructions?, choices? (choice), min?/max? (score) }. bool is stored as noul. No free-text answers.",
    additionalProperties: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["choice", "score", "bool", "noul"] },
        instructions: { type: "string" },
        choices: { type: "array", items: { type: "string" } },
        min: { type: "number" },
        max: { type: "number" },
      },
      required: ["type"],
    },
  };

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function actorOf(ctx: ClassifierToolCtx): string | null {
  return ctx.patOwnerUserId ?? ctx.authUserId;
}

/** Null on user JWTs so the RPC ignores the flag. PAT: true only with classifiers:write. */
function tokenMayWrite(ctx: ClassifierToolCtx): boolean | null {
  if (!ctx.patOwnerUserId) return null;
  return ctx.scopes.includes("classifiers:write");
}

function gateArgs(ctx: ClassifierToolCtx): { p_actor_user_id: string; p_token_may_write: boolean | null } {
  const actor = actorOf(ctx);
  if (!actor) {
    throw new Error("not_authorized");
  }
  return { p_actor_user_id: actor, p_token_may_write: tokenMayWrite(ctx) };
}

async function rpc(
  ctx: ClassifierToolCtx,
  fn: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const { data, error } = await ctx.sb.rpc(fn, { ...args, ...gateArgs(ctx) });
  if (error) throw error;
  return data;
}

export const CLASSIFIER_TOOLS: Record<string, ClassifierToolDef> = {
  classifier_flows_list: {
    scopes: ["classifiers:read"],
    description:
      "List classifier flows and their question-set versions (newest first). " +
      "can_edit is true when this caller may create or update. Archived flows are hidden " +
      "unless include_archived is true. Closed answer spaces only.",
    inputSchema: {
      type: "object",
      properties: { include_archived: { type: "boolean", default: false } },
    },
    async run(ctx) {
      const data = await rpc(ctx, "classifier_flows_list", {
        p_include_archived: ctx.args.include_archived === true,
      });
      return { ok: true, ...(data as Record<string, unknown>) };
    },
  },

  classifier_flow_get: {
    scopes: ["classifiers:read"],
    description: "Read one classifier flow and its question-set versions by flow_key.",
    inputSchema: {
      type: "object",
      properties: { flow_key: { type: "string" } },
      required: ["flow_key"],
    },
    async run(ctx) {
      const flowKey = str(ctx.args.flow_key);
      if (!flowKey) return { ok: false, error: "invalid_arguments", message: "flow_key is required" };
      const data = await rpc(ctx, "classifier_flow_get", { p_flow_key: flowKey });
      return { ok: true, ...(data as Record<string, unknown>) };
    },
  },

  classifier_flow_create: {
    scopes: ["classifiers:write"],
    description:
      "Create a classifier flow and its first pinned question set. New flows default disabled. " +
      "questions use a closed answer space: choice, score, or bool (stored as noul).",
    inputSchema: {
      type: "object",
      properties: {
        flow_key: { type: "string" },
        description: { type: "string" },
        questions: QUESTION_SCHEMA,
        retrieval_spec: { type: "object" },
        enabled: { type: "boolean", default: false },
        act_policy: { type: "object" },
        act_allowlist: { type: "array", items: { type: "string" } },
      },
      required: ["flow_key", "description", "questions"],
    },
    async run(ctx) {
      const flowKey = str(ctx.args.flow_key);
      const description = str(ctx.args.description);
      if (!flowKey) return { ok: false, error: "invalid_arguments", message: "flow_key is required" };
      if (!description) return { ok: false, error: "invalid_arguments", message: "description is required" };
      if (!ctx.args.questions || typeof ctx.args.questions !== "object") {
        return { ok: false, error: "invalid_arguments", message: "questions object is required" };
      }
      const data = await rpc(ctx, "classifier_flow_create", {
        p_flow_key: flowKey,
        p_description: description,
        p_questions: ctx.args.questions,
        p_retrieval_spec: ctx.args.retrieval_spec ?? null,
        p_enabled: ctx.args.enabled ?? false,
        p_act_policy: ctx.args.act_policy ?? null,
        p_act_allowlist: ctx.args.act_allowlist ?? null,
      });
      return { ok: true, ...(data as Record<string, unknown>) };
    },
  },

  classifier_flow_update: {
    scopes: ["classifiers:write"],
    description:
      "Edit classifier flow metadata: description, enabled, act_policy, act_allowlist. " +
      "Does not change the pinned question set.",
    inputSchema: {
      type: "object",
      properties: {
        flow_key: { type: "string" },
        description: { type: "string" },
        enabled: { type: "boolean" },
        act_policy: { type: "object" },
        act_allowlist: { type: "array", items: { type: "string" } },
      },
      required: ["flow_key"],
    },
    async run(ctx) {
      const flowKey = str(ctx.args.flow_key);
      if (!flowKey) return { ok: false, error: "invalid_arguments", message: "flow_key is required" };
      const data = await rpc(ctx, "classifier_flow_update", {
        p_flow_key: flowKey,
        p_description: ctx.args.description ?? null,
        p_enabled: ctx.args.enabled ?? null,
        p_act_policy: ctx.args.act_policy ?? null,
        p_act_allowlist: ctx.args.act_allowlist ?? null,
      });
      return { ok: true, ...(data as Record<string, unknown>) };
    },
  },

  classifier_flow_archive: {
    scopes: ["classifiers:write"],
    description:
      "Archive (soft delete) a classifier flow, or restore it with archived=false. Archiving forces " +
      "the flow disabled so it stops running and hides it from default lists; runs and question sets " +
      "are kept. Restore leaves it disabled. Caller must be the flow owner or an app admin.",
    inputSchema: {
      type: "object",
      properties: {
        flow_key: { type: "string" },
        archived: { type: "boolean", default: true },
      },
      required: ["flow_key"],
    },
    async run(ctx) {
      const flowKey = str(ctx.args.flow_key);
      if (!flowKey) return { ok: false, error: "invalid_arguments", message: "flow_key is required" };
      const data = await rpc(ctx, "classifier_flow_archive", {
        p_flow_key: flowKey,
        p_archived: ctx.args.archived === false ? false : true,
      });
      return { ok: true, ...(data as Record<string, unknown>) };
    },
  },

  classifier_question_set_create: {
    scopes: ["classifiers:write"],
    description:
      "Append an immutable question-set version on a flow. Identical content returns the existing version. " +
      "Set pin true to point the flow at this version. bool is stored as noul.",
    inputSchema: {
      type: "object",
      properties: {
        flow_key: { type: "string" },
        questions: QUESTION_SCHEMA,
        retrieval_spec: { type: "object" },
        pin: { type: "boolean", default: false },
      },
      required: ["flow_key", "questions"],
    },
    async run(ctx) {
      const flowKey = str(ctx.args.flow_key);
      if (!flowKey) return { ok: false, error: "invalid_arguments", message: "flow_key is required" };
      if (!ctx.args.questions || typeof ctx.args.questions !== "object") {
        return { ok: false, error: "invalid_arguments", message: "questions object is required" };
      }
      const data = await rpc(ctx, "classifier_question_set_create", {
        p_flow_key: flowKey,
        p_questions: ctx.args.questions,
        p_retrieval_spec: ctx.args.retrieval_spec ?? null,
        p_pin: ctx.args.pin ?? false,
      });
      return { ok: true, ...(data as Record<string, unknown>) };
    },
  },

  classifier_question_set_pin: {
    scopes: ["classifiers:write"],
    description: "Pin an existing question-set version on its flow. The set must belong to that flow.",
    inputSchema: {
      type: "object",
      properties: {
        flow_key: { type: "string" },
        question_set_id: { type: "string" },
      },
      required: ["flow_key", "question_set_id"],
    },
    async run(ctx) {
      const flowKey = str(ctx.args.flow_key);
      const id = str(ctx.args.question_set_id);
      if (!flowKey) return { ok: false, error: "invalid_arguments", message: "flow_key is required" };
      if (!id) return { ok: false, error: "invalid_arguments", message: "question_set_id is required" };
      const data = await rpc(ctx, "classifier_question_set_pin", {
        p_flow_key: flowKey,
        p_question_set_id: id,
      });
      return { ok: true, ...(data as Record<string, unknown>) };
    },
  },
};
