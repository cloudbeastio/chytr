/**
 * Desk scratch pad + desk memory (T#######).
 *
 * Scratch pad lives on projects.agent_state.scratchpad.
 * Desk memory lives in public.desk_memory.
 * entity_notes is for entity and meeting notes only. These tools never write it.
 *
 * Desk isolation is a convention, not a security boundary. The RPCs allow an
 * admin to see every desk and a member to see desks they own.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

const SCRATCHPAD_MAX_BYTES = 16 * 1024;
const MEMORY_BODY_MAX_BYTES = 64 * 1024;

export type DeskToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
  /** T#######: declared actor runtime, validated against ops.agent_runtimes by the dispatcher. */
  actorRuntimeId?: string | null;
};

export type DeskToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: DeskToolCtx) => Promise<unknown>;
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function actorOf(ctx: DeskToolCtx): string | null {
  return ctx.patOwnerUserId ?? ctx.authUserId;
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function requireDesk(ctx: DeskToolCtx): { deskId: string; actor: string } | { error: string } {
  const deskId = str(ctx.args.desk_id);
  if (!deskId) return { error: "desk_id_required" };
  if (!UUID_RE.test(deskId)) return { error: "desk_id_invalid" };
  const actor = actorOf(ctx);
  if (!actor) return { error: "auth" };
  return { deskId, actor };
}

async function callRpc(
  ctx: DeskToolCtx,
  tool: string,
  fn: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  try {
    const { data, error } = await ctx.serviceSb.rpc(fn, args);
    if (error) {
      console.error(`[mcp] ${tool}`, error.message ?? error);
      throw error;
    }
    return data;
  } catch (e) {
    console.error(`[mcp] ${tool} failed`, e instanceof Error ? e.message : e);
    throw e;
  }
}

export const DESK_MEMORY_TOOLS: Record<string, DeskToolDef> = {
  desk_scratchpad_get: {
    scopes: ["projects:read"],
    description:
      "Read one desk's scratch pad (projects.agent_state.scratchpad) plus agent_state_updated_at. desk_id is the project id. Desk isolation is a convention, not a security boundary.",
    inputSchema: {
      type: "object",
      properties: {
        desk_id: { type: "string", description: "public.projects.id" },
      },
      required: ["desk_id"],
    },
    async run(ctx) {
      const gate = requireDesk(ctx);
      if ("error" in gate) return { ok: false, error: gate.error };
      return callRpc(ctx, "desk_scratchpad_get", "desk_scratchpad_get", {
        p_desk_id: gate.deskId,
        p_actor: gate.actor,
      });
    },
  },

  desk_scratchpad_set: {
    scopes: ["projects:write"],
    description:
      "Overwrite one desk's scratch pad. 16 KiB cap. Pass expected_updated_at from a prior read; a stale value returns error=conflict and current_updated_at. Other agent_state keys are kept. Empty text clears the pad. The server stamps agent_state_updated_by from the token user. p_actor is that user, sent on the service client.",
    inputSchema: {
      type: "object",
      properties: {
        desk_id: { type: "string", description: "public.projects.id" },
        text: { type: "string", description: "Full pad text. Max 16384 bytes." },
        expected_updated_at: {
          type: "string",
          description: "ISO-8601 agent_state_updated_at from desk_scratchpad_get. Omit to overwrite without a conflict check.",
        },
      },
      required: ["desk_id", "text"],
    },
    async run(ctx) {
      const gate = requireDesk(ctx);
      if ("error" in gate) return { ok: false, error: gate.error };
      if (typeof ctx.args.text !== "string") {
        return { ok: false, error: "text_required" };
      }
      if (byteLength(ctx.args.text) > SCRATCHPAD_MAX_BYTES) {
        return { ok: false, error: "too_large", max_bytes: SCRATCHPAD_MAX_BYTES };
      }
      const expected = str(ctx.args.expected_updated_at);
      return callRpc(ctx, "desk_scratchpad_set", "desk_scratchpad_set", {
        p_desk_id: gate.deskId,
        p_text: ctx.args.text,
        p_expected_updated_at: expected || null,
        p_written_by: `mcp:${gate.actor}`,
        p_actor: gate.actor,
      });
    },
  },

  desk_memory_append: {
    scopes: ["projects:write"],
    description:
      "Append one desk_memory row. No update of an existing row and no delete. Does not write entity_notes. author_runtime_id is the caller's declared actor_runtime_id (validated against ops.agent_runtimes by the dispatcher, T#######); null when none is declared.",
    inputSchema: {
      type: "object",
      properties: {
        desk_id: { type: "string", description: "public.projects.id" },
        body: { type: "string" },
      },
      required: ["desk_id", "body"],
    },
    async run(ctx) {
      const gate = requireDesk(ctx);
      if ("error" in gate) return { ok: false, error: gate.error };
      const body = typeof ctx.args.body === "string" ? ctx.args.body : "";
      if (!body.trim()) return { ok: false, error: "body_required" };
      if (byteLength(body) > MEMORY_BODY_MAX_BYTES) {
        return { ok: false, error: "body_too_large", max_bytes: MEMORY_BODY_MAX_BYTES };
      }
      return callRpc(ctx, "desk_memory_append", "desk_memory_append", {
        p_desk_id: gate.deskId,
        p_body: body,
        // T#######: only the dispatcher-validated runtime, never a raw arg.
        p_author_runtime_id: ctx.actorRuntimeId ?? null,
        p_actor: gate.actor,
      });
    },
  },

  desk_memory_list: {
    scopes: ["projects:read"],
    description:
      "List desk memory. Default is pinned rows plus the last 30 days of live rows. days changes the live window (default 30, capped at 30 for live rows). include_all adds archived and aged rows. This call does not archive. Nothing is deleted. Pinned rows are never archived.",
    inputSchema: {
      type: "object",
      properties: {
        desk_id: { type: "string", description: "public.projects.id" },
        days: { type: "number", description: "Live window in days. Default 30." },
        include_all: { type: "boolean", description: "Include archived rows. Default false." },
      },
      required: ["desk_id"],
    },
    async run(ctx) {
      const gate = requireDesk(ctx);
      if ("error" in gate) return { ok: false, error: gate.error };
      const days = ctx.args.days == null ? null : Number(ctx.args.days);
      if (days != null && !Number.isFinite(days)) {
        return { ok: false, error: "days_invalid" };
      }
      return callRpc(ctx, "desk_memory_list", "desk_memory_list", {
        p_desk_id: gate.deskId,
        p_days: days == null ? 30 : Math.trunc(days),
        p_include_all: ctx.args.include_all === true,
        p_actor: gate.actor,
      });
    },
  },

  desk_memory_pin: {
    scopes: ["projects:write"],
    description:
      "Pin or unpin one desk_memory row on this desk. Pinning clears archived_at. Unpinning does not delete the row.",
    inputSchema: {
      type: "object",
      properties: {
        desk_id: { type: "string", description: "public.projects.id" },
        memory_id: { type: "string", description: "public.desk_memory.id" },
        pinned: { type: "boolean" },
      },
      required: ["desk_id", "memory_id", "pinned"],
    },
    async run(ctx) {
      const gate = requireDesk(ctx);
      if ("error" in gate) return { ok: false, error: gate.error };
      const memoryId = str(ctx.args.memory_id);
      if (!UUID_RE.test(memoryId)) return { ok: false, error: "not_found" };
      if (typeof ctx.args.pinned !== "boolean") {
        return { ok: false, error: "memory_id_and_pinned_required" };
      }
      return callRpc(ctx, "desk_memory_pin", "desk_memory_pin", {
        p_desk_id: gate.deskId,
        p_memory_id: memoryId,
        p_pinned: ctx.args.pinned,
        p_actor: gate.actor,
      });
    },
  },

  desk_context_get: {
    scopes: ["projects:read"],
    description:
      "Read one desk's scratch pad and its memory list (pinned plus the last 30 days unless days / include_all say otherwise). Same payload task_pickup puts on desk_context.",
    inputSchema: {
      type: "object",
      properties: {
        desk_id: { type: "string", description: "public.projects.id" },
        days: { type: "number", description: "Live memory window. Default 30." },
        include_all: { type: "boolean", description: "Include archived memory rows. Default false." },
      },
      required: ["desk_id"],
    },
    async run(ctx) {
      const gate = requireDesk(ctx);
      if ("error" in gate) return { ok: false, error: gate.error };
      const days = ctx.args.days == null ? null : Number(ctx.args.days);
      if (days != null && !Number.isFinite(days)) {
        return { ok: false, error: "days_invalid" };
      }
      return callRpc(ctx, "desk_context_get", "desk_context_get", {
        p_desk_id: gate.deskId,
        p_actor: gate.actor,
        p_days: days == null ? 30 : Math.trunc(days),
        p_include_all: ctx.args.include_all === true,
      });
    },
  },
};
