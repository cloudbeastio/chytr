/**
 * T####### M12 — MCP Goose internal requests (goose_ask, goose_request_status).
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { requestJsonForEnqueue, validateGooseRequestBody } from "../_shared/gooseRequestContract.ts";

export type GooseRequestToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  actorRuntimeId?: string | null;
};

export type GooseRequestToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run(ctx: GooseRequestToolCtx): Promise<unknown>;
};

const INLINE_WAIT_MS = 8000;
const POLL_MS = 400;

const ASK_INPUT = {
  type: "object", properties: {
    request_key: { type: "string", description: "Caller-unique key (1–200 chars) per runtime principal." },
    intent: { type: "string", enum: ["ask", "plan", "investigate", "brief"] },
    question: { type: "string" },
    scope: {
      type: "object",
      properties: {
        project_id: { type: "string" },
        task_id: { type: "string" },
        work_item_id: { type: "string" },
      },
    },
    source_refs: {
      type: "array",
      items: {
        type: "object",
        properties: { table: { type: "string" }, id: { type: "string" } },
        required: ["table", "id"],
      },
    },
    deadline_ms: { type: "number" },
    actor_runtime_id: {
      type: "string",
      description: "Required: validated ops.agent_runtimes id (runtime principal).",
    },
  },
  required: ["request_key", "intent", "question", "actor_runtime_id"],
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const GOOSE_REQUEST_TOOLS: Record<string, GooseRequestToolDef> = {
  goose_ask: {
    scopes: ["goose:ask"],
    description:
      "Enqueue a Goose internal request as the declared runtime principal (read-only v1). " +
      "Polls status for up to 8s; otherwise returns queued/running for follow-up via goose_request_status.",
    inputSchema: ASK_INPUT,
    async run(ctx) {
      const actor = ctx.actorRuntimeId;
      if (!actor) {
        return { ok: false, error: "actor_runtime_required", message: "goose_ask requires actor_runtime_id" };
      }
      const viewer = ctx.patOwnerUserId ?? ctx.authUserId;
      if (!viewer) {
        return { ok: false, error: "bad_request", message: "viewer user required" };
      }

      const validated = validateGooseRequestBody({ ...ctx.args, actor_runtime_id: actor });
      if (!validated.ok) {
        return { ok: false, error: validated.error, detail: validated.detail };
      }

      const { data: enq, error: enqErr } = await ctx.serviceSb.rpc("goose_request_enqueue", {
        p_principal_kind: "runtime",
        p_principal_id: actor,
        p_viewer_user_id: viewer,
        p_actor_runtime_id: actor,
        p_request: requestJsonForEnqueue(validated.normalized),
      });
      if (enqErr) throw enqErr;
      const row = enq as Record<string, unknown>;
      if (row.ok === false) {
        return { ok: false, error: row.error ?? "enqueue_failed" };
      }
      const requestId = String(row.request_id ?? "");
      const status = String(row.status ?? "queued");
      if (status === "answered" || status === "held" || status === "failed") {
        return { request_id: requestId, status, result: row.result ?? null };
      }

      const deadline = Date.now() + INLINE_WAIT_MS;
      let lastStatus = status;
      while (Date.now() < deadline) {
        await sleep(POLL_MS);
        const { data: st, error: stErr } = await ctx.serviceSb.rpc("goose_request_status", {
          p_request_id: requestId,
          p_principal_kind: "runtime",
          p_principal_id: actor,
        });
        if (stErr) throw stErr;
        const stRow = st as Record<string, unknown>;
        if (stRow.found === false) break;
        lastStatus = String(stRow.status ?? lastStatus);
        if (lastStatus === "answered" || lastStatus === "held" || lastStatus === "failed") {
          return { request_id: requestId, status: lastStatus, result: stRow.result ?? null };
        }
      }
      return { request_id: requestId, status: lastStatus };
    },
  },
  goose_request_status: {
    scopes: ["goose:ask"],
    description: "Poll a Goose internal request by id for the declared runtime principal.",
    inputSchema: {
      type: "object",
      properties: {
        request_id: { type: "string" },
        actor_runtime_id: { type: "string" },
      },
      required: ["request_id", "actor_runtime_id"],
    },
    async run(ctx) {
      const actor = ctx.actorRuntimeId;
      if (!actor) {
        return { ok: false, error: "actor_runtime_required" };
      }
      const requestId = String(ctx.args.request_id ?? "");
      const { data, error } = await ctx.serviceSb.rpc("goose_request_status", {
        p_request_id: requestId,
        p_principal_kind: "runtime",
        p_principal_id: actor,
      });
      if (error) throw error;
      return data;
    },
  },
};