import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { corsForRequest, jsonResponse, preflight } from "../_shared/cors.ts";

function userClient(jwt: string) {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !key) throw new Error("missing env");
  return createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function bearer(req: Request): string | null {
  const h = req.headers.get("Authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : null;
}

Deno.serve(async (req) => {
  const pf = preflight(req);
  if (pf) return pf;
  try {
    const jwt = bearer(req);
    if (!jwt) {
      return jsonResponse({ error: "missing_bearer" }, req, { status: 401 });
    }
    const supabase = userClient(jwt);
    const { data: u, error: ue } = await supabase.auth.getUser(jwt);
    if (ue || !u.user) {
      return jsonResponse({ error: "invalid_session" }, req, { status: 401 });
    }

    if (req.method === "GET") {
      const { data, error } = await supabase.rpc("list_api_tokens");
      if (error) {
        return jsonResponse({ error: error.message }, req, { status: 400 });
      }
      return jsonResponse({ tokens: data ?? [] }, req);
    }

    if (req.method === "POST") {
      const body = await req.json().catch(() => ({})) as Record<string, unknown>;
      const op = String(body.op ?? "issue");
      if (op === "revoke") {
        const id = String(body.id ?? "");
        if (!id) {
          return jsonResponse({ error: "id_required" }, req, { status: 400 });
        }
        const { error } = await supabase.rpc("revoke_api_token", {
          p_id: id,
        });
        if (error) {
          return jsonResponse({ error: error.message }, req, { status: 400 });
        }
        return jsonResponse({ ok: true }, req);
      }
      if (op === "update_scopes") {
        const id = String(body.id ?? "");
        const scopes = Array.isArray(body.scopes) ? (body.scopes as string[]) : [];
        if (!id) {
          return jsonResponse({ error: "id_required" }, req, { status: 400 });
        }
        const { error } = await supabase.rpc("update_api_token_scopes", {
          p_id: id,
          p_scopes: scopes,
        });
        if (error) {
          return jsonResponse({ error: error.message }, req, { status: 400 });
        }
        return jsonResponse({ ok: true }, req);
      }
      if (op !== "issue" && op !== "") {
        return jsonResponse({ error: "unknown_op" }, req, { status: 400 });
      }
      if (body.workspace_id !== undefined) {
        return jsonResponse({ error: "workspace_id_forbidden" }, req, { status: 400 });
      }
      const name = String(body.name ?? "default");
      const scopes = (body.scopes as string[]) ?? [];
      const ttl_preset = String(body.ttl_preset ?? "7d");
      const headerWs = req.headers.get("x-workspace")?.trim() ?? "";
      const issueArgs: {
        p_name: string;
        p_scopes: string[];
        p_ttl_preset: string;
        p_workspace_id?: string;
      } = {
        p_name: name,
        p_scopes: scopes,
        p_ttl_preset: ttl_preset,
      };
      if (headerWs) issueArgs.p_workspace_id = headerWs;
      const { data, error } = await supabase.rpc("issue_api_token", issueArgs);
      if (error) {
        return jsonResponse({ error: error.message }, req, { status: 400 });
      }
      const row = Array.isArray(data) ? data[0] : data as Record<string, unknown>;
      const normalized = {
        id: row?.out_id ?? row?.id,
        token_plaintext: row?.out_token_plaintext ?? row?.token_plaintext,
        prefix: row?.out_prefix ?? row?.prefix,
        expires_at: row?.out_expires_at ?? row?.expires_at,
      };
      return jsonResponse({ token: normalized }, req);
    }

    return jsonResponse({ error: "method_not_allowed" }, req, { status: 405 });
  } catch (e) {
    console.error("[auth-pat]", e);
    return jsonResponse({ error: "server_error" }, req, { status: 500 });
  }
});
