/**
 * T####### — sanctioned MCP tool to bind an API token to an agent runtime.
 * Wired into TOOLS via spread in index.ts (TOKEN_BIND_TOOLS) — this file is the SoT.
 *
 * Why: task_pr_check_complete needs the caller's PAT bound to the check role's runtime
 * (api_tokens.metadata.runtime_id); before this the only way to set that was a hand-run
 * UPDATE, which no agent is allowed to do (Reviewer's check failed token_not_bound_to_runtime).
 *
 * Contract:
 *  - Input is the token's IDENTITY (api_tokens.id) + runtime_id. Never the secret: an argument
 *    that looks like a token secret (cbpat_… / long opaque string) is refused before any DB call,
 *    and nothing returned carries token_hash or a secret.
 *  - Writes ONLY api_tokens.metadata.runtime_id, via the service-role-only RPC
 *    public.api_token_bind_runtime (migration 20261110171000), which also refuses revoked tokens,
 *    a token already bound to a different runtime, and any runtime that is not one of the
 *    pr-gate check runtimes (CPO / QA). Every attempt is audited in
 *    public.api_token_runtime_bind_audit (who, which PAT, outcome, reason).
 *  - Gated by its own scope runtimes:bind (own permission set 'runtimes-bind', not in the OAuth
 *    floor). The central gate in index.ts enforces it; run() re-checks (defence in depth).
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

export type TokenBindToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  patId?: string | null;
  scopes?: string[];
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
};

export type TokenBindToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: TokenBindToolCtx) => Promise<unknown>;
};

export const RUNTIMES_BIND_SCOPE = "runtimes:bind";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** True when a value looks like a token SECRET rather than an id — we never accept one. */
export function looksLikeSecret(v: unknown): boolean {
  const s = str(v);
  if (!s) return false;
  if (/^cbpat_/i.test(s)) return true;
  return !UUID_RE.test(s) && s.length >= 24;
}

export const TOKEN_BIND_TOOLS: Record<string, TokenBindToolDef> = {
  api_token_bind_runtime: {
    scopes: [RUNTIMES_BIND_SCOPE],
    description:
      "T####### — bind an API token to an agent runtime (writes only api_tokens.metadata.runtime_id). " +
      "Pass the token's id (api_tokens.id) — NEVER the token secret — and the runtime_id. Bindable runtimes are the " +
      "pr-gate check runtimes only (CPO / QA). Refuses revoked tokens and a token already bound to another runtime. " +
      "Requires runtimes:bind. Every attempt is audited (api_token_runtime_bind_audit).",
    inputSchema: {
      type: "object",
      properties: {
        token_id: { type: "string", description: "api_tokens.id (uuid) of the token to bind. Not the secret." },
        runtime_id: { type: "string", description: "ops.agent_runtimes.id to bind it to (CPO or QA runtime)." },
        note: { type: "string", description: "Why — e.g. the approval / task (T#######)." },
      },
      required: ["token_id", "runtime_id"],
    },
    async run(ctx) {
      if (!(ctx.scopes ?? []).some((s) => s.trim().toLowerCase() === RUNTIMES_BIND_SCOPE)) {
        return { ok: false, error: "forbidden", status: 403, message: `requires ${RUNTIMES_BIND_SCOPE}` };
      }
      const actor = ctx.patOwnerUserId ?? ctx.authUserId ?? null;
      if (!actor) return { ok: false, error: "auth", message: "no owner for token" };

      for (const k of ["token_id", "runtime_id", "token", "secret"]) {
        if (looksLikeSecret(ctx.args[k])) {
          return {
            ok: false,
            error: "secret_refused",
            message: `${k} looks like a token secret — pass the token's id (api_tokens.id), never its value`,
          };
        }
      }
      if ("token" in ctx.args || "secret" in ctx.args) {
        return { ok: false, error: "invalid_arguments", message: "only token_id + runtime_id (+ note) are accepted" };
      }
      const tokenId = str(ctx.args.token_id);
      const runtimeId = str(ctx.args.runtime_id);
      if (!UUID_RE.test(tokenId) || !UUID_RE.test(runtimeId)) {
        return { ok: false, error: "invalid_arguments", message: "token_id and runtime_id must be uuids" };
      }

      const { data, error } = await ctx.serviceSb.rpc("api_token_bind_runtime", {
        p_token_id: tokenId,
        p_runtime_id: runtimeId,
        p_actor_user_id: actor,
        p_actor_token_id: ctx.patId ?? null,
        p_note: str(ctx.args.note) || null,
      });
      if (error) return { ok: false, error: "rpc_failed", message: String(error.message ?? error) };
      return data;
    },
  },
};
