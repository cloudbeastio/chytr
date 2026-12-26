import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { jsonResponse, preflight } from "../cors.ts";
import { sha256Hex } from "../hash.ts";
import { insertMcpAuditLog } from "./audit.ts";
import { authenticateToken, bearer, svc, type AuthOk } from "./auth.ts";
import { rejectPatSuppliedWorkspace } from "../patWorkspaceGuard.ts";
import { hasScopes, MCP_OAUTH_READ_SCOPES, resolveEffectiveScopes } from "./scopes.ts";
import { createResourceMeta } from "./resourceMeta.ts";

export type ToolCtx = {
  sb: SupabaseClient;
  args: Record<string, unknown>;
  scopes: string[];
  patOwnerUserId: string | null;
  authUserId: string | null;
  requestStartedMs: number;
  serviceSb: SupabaseClient;
  bearerForEdge: string;
  /** Home workspace from resolve_pat_token. Null for OAuth. Never taken from tool args. */
  patWorkspaceId?: string | null;
};

export type ToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: ToolCtx) => Promise<unknown>;
};

export type PlatformMcpHandlerConfig = {
  serverName: string;
  serverVersion: string;
  fnName: string;
  tools: Record<string, ToolDef>;
};

const MCP_TOOL_RESULT_MAX_CHARS = 120_000;

function stringifyToolResult(result: unknown): string {
  try {
    const s = JSON.stringify(result, (_k, v) => (typeof v === "bigint" ? String(v) : v));
    if (s.length <= MCP_TOOL_RESULT_MAX_CHARS) return s;
    return JSON.stringify({
      _truncated: true,
      _max_chars: MCP_TOOL_RESULT_MAX_CHARS,
      preview: `${s.slice(0, MCP_TOOL_RESULT_MAX_CHARS)}…`,
    });
  } catch {
    return JSON.stringify({ error: "result_not_json_serializable" });
  }
}

function formatRpcOrUnknownError(e: unknown): string {
  if (e instanceof Error) {
    const any = e as Error & { code?: string | number; details?: string; hint?: string };
    const bits = [any.message];
    if (any.code != null && String(any.code).length) bits.push(`[${any.code}]`);
    if (typeof any.details === "string" && any.details.length) bits.push(any.details);
    if (typeof any.hint === "string" && any.hint.length) bits.push(`hint: ${any.hint}`);
    if (bits.length > 1) return bits.filter(Boolean).join(" ");
    return any.message;
  }
  if (e && typeof e === "object") {
    const o = e as Record<string, unknown>;
    const msg = typeof o.message === "string" ? o.message : "";
    const code = o.code != null ? String(o.code) : "";
    const details = typeof o.details === "string" ? o.details : "";
    const hint = typeof o.hint === "string" ? o.hint : "";
    if (msg || code || details || hint) {
      const parts = [msg, code ? `[${code}]` : "", details, hint ? `hint: ${hint}` : ""].filter(Boolean);
      return parts.join(" ");
    }
  }
  try {
    const s = JSON.stringify(e);
    return s.length > 2_000 ? `${s.slice(0, 2_000)}…` : s;
  } catch {
    return String(e);
  }
}

async function authContext(auth: AuthOk, serviceSb: SupabaseClient): Promise<{
  sb: SupabaseClient;
  scopes: string[];
  patOwnerUserId: string | null;
  authUserId: string | null;
  patId: string | null;
  patWorkspaceId: string | null;
}> {
  if (auth.kind === "pat") {
    return {
      sb: auth.sb,
      scopes: auth.scopes,
      patOwnerUserId: auth.ownerUserId,
      authUserId: null,
      patId: auth.patId,
      patWorkspaceId: auth.workspaceId,
    };
  }
  // OAuth JWT caller: effective scopes = whatever public.user_effective_scopes(uuid)
  // returns — floor ∪ per-user grants, resolved in one place in the DB
  // ((internal design doc) §2/§6,
  // Phase 1). The resolver's array is used directly on success (no TS-side
  // re-union — it already includes the floor via pat_scopes.oauth_default). On RPC
  // error or a non-array result we fail CLOSED to MCP_OAUTH_READ_SCOPES (read-only),
  // never open.
  let rpcResult: { data: unknown; error: unknown } = { data: null, error: null };
  try {
    const { data, error } = await serviceSb.rpc("user_effective_scopes", {
      p_user_id: auth.userId,
    });
    if (error) console.error("[platformMcp] user_effective_scopes", error.message ?? error);
    rpcResult = { data, error };
  } catch (e) {
    console.error("[platformMcp] user_effective_scopes threw", e);
    rpcResult = { data: null, error: e };
  }
  return {
    sb: auth.sb,
    scopes: resolveEffectiveScopes(rpcResult, MCP_OAUTH_READ_SCOPES),
    patOwnerUserId: null,
    authUserId: auth.userId,
    patId: null,
    patWorkspaceId: null,
  };
}

export function createPlatformMcpHandler(config: PlatformMcpHandlerConfig) {
  const meta = createResourceMeta(config.fnName);
  const { resourceMetadataBody, mcpUnauthorizedJsonRpc, authorizationServerBase } = meta;
  const tools = config.tools;

  return async (req: Request): Promise<Response> => {
    const pf = preflight(req);
    if (pf) return pf;
    const started = Date.now();
    let patId: string | null = null;
    let authUserId: string | null = null;
    let toolName = "";
    let argsHash = "";
    let auditSb: SupabaseClient | null = null;
    let mcpPostBody: Record<string, unknown> | null = null;

    try {
      const token = bearer(req);

      if (!token) {
        if (req.method === "GET") {
          return jsonResponse(resourceMetadataBody(req), req, {
            headers: { "Cache-Control": "public, max-age=300" },
          });
        }
        if (req.method === "POST") {
          const body = await req.json().catch(() => ({})) as Record<string, unknown>;
          return mcpUnauthorizedJsonRpc(req, body.id ?? null);
        }
        return jsonResponse({ error: "method_not_allowed" }, req, { status: 405 });
      }

      const authResult = await authenticateToken(token);
      if (!authResult.ok) {
        if (authResult.reason === "invalid_pat") {
          return jsonResponse({ error: "pat_invalid" }, req, { status: 401 });
        }
        return jsonResponse({ error: "unauthorized" }, req, { status: 401 });
      }

      auditSb = svc();
      const ctx = await authContext(authResult.auth, auditSb);
      patId = ctx.patId;
      authUserId = ctx.authUserId;

      if (req.method === "GET") {
        return jsonResponse({
          protocol: "mcp",
          authorization_server: authorizationServerBase(req),
          tools: Object.keys(tools).map((name) => ({
            name,
            description: tools[name].description,
            scopes: tools[name].scopes.length ? tools[name].scopes : ["<dynamic>"],
          })),
        }, req);
      }

      if (req.method !== "POST") {
        return jsonResponse({ error: "method_not_allowed" }, req, { status: 405 });
      }

      const body = await req.json().catch(() => ({})) as Record<string, unknown>;
      mcpPostBody = body;
      const jsonrpc = body.jsonrpc;
      const id = body.id ?? null;
      const method = String(body.method ?? "");
      const params = (body.params as Record<string, unknown>) ?? {};

      if (jsonrpc !== "2.0") {
        return jsonResponse({ jsonrpc: "2.0", id, error: { code: -32600, message: "invalid jsonrpc" } }, req);
      }

      if (method === "initialize") {
        return jsonResponse({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: config.serverName, version: config.serverVersion },
          },
        }, req);
      }

      if (method.startsWith("notifications/")) {
        return new Response(null, { status: 204 });
      }

      if (method === "tools/list") {
        return jsonResponse({
          jsonrpc: "2.0",
          id,
          result: {
            tools: Object.keys(tools).map((name) => ({
              name,
              description: tools[name].description,
              inputSchema: tools[name].inputSchema,
            })),
          },
        }, req);
      }

      if (method === "tools/call") {
        const name = String(params.name ?? "");
        const args = (params.arguments as Record<string, unknown>) ?? {};
        toolName = name;
        argsHash = (await sha256Hex(JSON.stringify(args))).slice(0, 64);
        const def = tools[name];
        if (!def) {
          await insertMcpAuditLog(auditSb, {
            pat_token_id: patId,
            auth_user_id: authUserId,
            tool: name,
            args_hash: argsHash,
            status: "error",
            duration_ms: Date.now() - started,
            error: "unknown_tool",
          });
          return jsonResponse({
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: "tool not found" },
          }, req);
        }
        if (def.scopes.length && !hasScopes(ctx.scopes, def.scopes)) {
          await insertMcpAuditLog(auditSb, {
            pat_token_id: patId,
            auth_user_id: authUserId,
            tool: name,
            args_hash: argsHash,
            status: "forbidden",
            duration_ms: Date.now() - started,
          });
          return jsonResponse({
            jsonrpc: "2.0",
            id,
            error: { code: -32003, message: "insufficient_scope" },
          }, req);
        }
        const workspaceRejection = rejectPatSuppliedWorkspace(patId != null, args);
        if (workspaceRejection) {
          await insertMcpAuditLog(auditSb, {
            pat_token_id: patId,
            auth_user_id: authUserId,
            tool: name,
            args_hash: argsHash,
            status: "forbidden",
            duration_ms: Date.now() - started,
            error: workspaceRejection.error,
          });
          return jsonResponse({
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: workspaceRejection.error },
          }, req);
        }
        let result: unknown;
        let toolRunFailed = false;
        try {
          result = await def.run({
            sb: ctx.sb,
            args,
            scopes: ctx.scopes,
            patOwnerUserId: ctx.patOwnerUserId,
            authUserId: ctx.authUserId,
            requestStartedMs: started,
            serviceSb: auditSb,
            bearerForEdge: token,
            patWorkspaceId: ctx.patWorkspaceId,
          });
        } catch (e) {
          toolRunFailed = true;
          const errText = formatRpcOrUnknownError(e);
          console.error(`[${config.fnName}] tools/call ${name}`, errText);
          await insertMcpAuditLog(auditSb, {
            pat_token_id: patId,
            auth_user_id: authUserId,
            tool: name,
            args_hash: argsHash,
            status: "error",
            duration_ms: Date.now() - started,
            error: errText,
          });
          result = { tool_error: true, tool: name, message: errText };
        }
        if (!toolRunFailed) {
          await insertMcpAuditLog(auditSb, {
            pat_token_id: patId,
            auth_user_id: authUserId,
            tool: name,
            args_hash: argsHash,
            status: "ok",
            duration_ms: Date.now() - started,
          });
        }
        return jsonResponse({
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: stringifyToolResult(result) }] },
        }, req);
      }

      return jsonResponse({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: "method not found" },
      }, req);
    } catch (e) {
      const msg = formatRpcOrUnknownError(e);
      console.error(`[${config.fnName}] unhandled`, msg);
      try {
        await insertMcpAuditLog(svc(), {
          pat_token_id: patId,
          auth_user_id: authUserId,
          tool: toolName || "unknown",
          args_hash: argsHash || "none",
          status: "error",
          duration_ms: Date.now() - started,
          error: msg,
        });
      } catch {
        /* ignore */
      }
      if (mcpPostBody && mcpPostBody["jsonrpc"] === "2.0" && "id" in mcpPostBody) {
        return jsonResponse(
          {
            jsonrpc: "2.0",
            id: mcpPostBody["id"],
            error: { code: -32603, message: msg },
          },
          req,
          { status: 200 },
        );
      }
      return jsonResponse({ error: msg }, req, { status: 500 });
    }
  };
}
