/**
 * Decision-flow graph tools (T#######).
 *
 * list / get / create wrap the decisions_graph_* RPCs.
 * test dry-runs the saved flow through decisionGraphEval (same module the
 * Cockpit /test route uses). No provider call, no run row, no act.
 *
 * Scopes already exist: decisions:read / decisions:write (Rank-1 migration).
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  normalizeFixtureAnswers,
  pathFromDetail,
  validateDescription,
  validateFlowKey,
  type GraphEvalSource,
} from "../_shared/decisionGraphEval.ts";

export type DecisionGraphToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
};

export type DecisionGraphToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: DecisionGraphToolCtx) => Promise<unknown>;
};

function actorId(ctx: DecisionGraphToolCtx): string | null {
  return ctx.patOwnerUserId ?? ctx.authUserId;
}

function rpcFail(error: { message?: string }, fallback: string) {
  const message = error.message || fallback;
  return { ok: false, error: "rpc", message };
}

async function loadGraph(sb: SupabaseClient, flowKey: string): Promise<GraphEvalSource> {
  const { data, error } = await sb.rpc("decisions_graph_get", { p_flow_key: flowKey });
  if (error) throw new Error(error.message || "decisions_graph_get failed");
  return data as GraphEvalSource;
}

export const DECISION_GRAPH_TOOLS: Record<string, DecisionGraphToolDef> = {
  decision_flow_list: {
    scopes: ["decisions:read"],
    description:
      "List every decision flow (flow_key, description, enabled, question-set version, binding count) plus can_create. Wraps decisions_graph_list.",
    inputSchema: { type: "object", properties: {} },
    async run({ sb }) {
      const { data, error } = await sb.rpc("decisions_graph_list");
      if (error) return rpcFail(error, "decisions_graph_list failed");
      return { ok: true, ...(data as object) };
    },
  },

  decision_flow_get: {
    scopes: ["decisions:read"],
    description:
      "Load one decision flow (question set, bindings, latest run) and the live path highlight. Wraps decisions_graph_get. Dry-run path only — does not execute.",
    inputSchema: {
      type: "object",
      properties: { flow_key: { type: "string" } },
      required: ["flow_key"],
    },
    async run({ sb, args }) {
      const flowKey = String(args.flow_key ?? "").trim();
      const keyErr = validateFlowKey(flowKey);
      if (keyErr) return { ok: false, error: "invalid_arguments", message: keyErr };
      try {
        const detail = await loadGraph(sb, flowKey);
        return { ok: true, ...detail, live_path: pathFromDetail(detail, { source: "live" }) };
      } catch (e) {
        return { ok: false, error: "rpc", message: e instanceof Error ? e.message : String(e) };
      }
    },
  },

  decision_flow_create: {
    scopes: ["decisions:write"],
    description:
      "Create a disabled decision flow plus question set v1 (default yes/no outcome, thresholds 1.0, empty act allowlist). Admin only. Wraps decisions_graph_create. Does not run the flow.",
    inputSchema: {
      type: "object",
      properties: {
        flow_key: { type: "string" },
        description: { type: "string" },
        questions: {
          type: "object",
          description: "Optional question map. Omit for a single yes/no outcome question.",
        },
      },
      required: ["flow_key", "description"],
    },
    async run(ctx) {
      const flowKey = String(ctx.args.flow_key ?? "").trim();
      const description = String(ctx.args.description ?? "").trim();
      const keyErr = validateFlowKey(flowKey);
      if (keyErr) return { ok: false, error: "invalid_arguments", message: keyErr };
      const descErr = validateDescription(description);
      if (descErr) return { ok: false, error: "invalid_arguments", message: descErr };
      const actor = actorId(ctx);
      if (!actor) return { ok: false, error: "auth", message: "no owner for token" };
      const questions = ctx.args.questions ?? null;
      if (questions != null && (typeof questions !== "object" || Array.isArray(questions))) {
        return { ok: false, error: "invalid_arguments", message: "questions must be an object" };
      }
      const { data, error } = await ctx.sb.rpc("decisions_graph_create", {
        p_flow_key: flowKey,
        p_description: description,
        p_questions: questions,
        p_actor_user_id: actor,
      });
      if (error) return rpcFail(error, "decisions_graph_create failed");
      const detail = data as GraphEvalSource;
      return { ok: true, ...detail, live_path: pathFromDetail(detail, { source: "live" }) };
    },
  },

  decision_flow_test: {
    scopes: ["decisions:read"],
    description:
      "Dry-run a saved decision flow against fixture answers (confidence 0-1, optional choice or escalate/blocked_by_rule verdict). Returns the path highlight. Writes nothing and calls no provider. Same eval as POST /cockpit/api/decisions/graph/:flowKey/test.",
    inputSchema: {
      type: "object",
      properties: {
        flow_key: { type: "string" },
        answers: {
          type: "array",
          items: {
            type: "object",
            properties: {
              question_key: { type: "string" },
              confidence: { type: "number" },
              answer_choice: { type: "string" },
              verdict: { type: "string", enum: ["auto", "hold", "escalate", "blocked_by_rule"] },
            },
            required: ["question_key"],
          },
        },
      },
      required: ["flow_key"],
    },
    async run({ sb, args }) {
      const flowKey = String(args.flow_key ?? "").trim();
      const keyErr = validateFlowKey(flowKey);
      if (keyErr) return { ok: false, error: "invalid_arguments", message: keyErr };
      const fixture = normalizeFixtureAnswers(args.answers ?? []);
      if (!fixture.ok) return { ok: false, error: "invalid_arguments", message: fixture.error };
      try {
        const detail = await loadGraph(sb, flowKey);
        return pathFromDetail(detail, { source: "test", answers: fixture.answers });
      } catch (e) {
        return { ok: false, error: "rpc", message: e instanceof Error ? e.message : String(e) };
      }
    },
  },
};
