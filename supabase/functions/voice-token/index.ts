/**
 * POST: validates user JWT, revokes prior voice-session PATs, mints new PAT + xAI ephemeral client secret for Voice Agent WebSocket.
 * Voice PAT name is fixed ("Voice agent session"); scopes are a READ-MOSTLY bundle
 * (every grantable *:read scope + voice:write) — never the full allowlist.
 */
import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { corsForRequest, jsonResponse, preflight } from "../_shared/cors.ts";
import { getIntegrationSecretSvc } from "../_shared/integrationSecret.ts";

const VOICE_TOKEN_NAMES = new Set(["voice-session", "Voice agent session"]);

/**
 * Grantable-scope universe fallback, mirroring public._pat_allowed_scopes()
 * when the pat_allowed_scopes_list RPC is unreachable. This is NOT what a
 * voice session gets — toVoiceScopes() narrows it below.
 */
const PAT_ALLOWED_SCOPES_FALLBACK = [
  "activities:read",
  "activities:write",
  "mentions:read",
  "mentions:write",
  "contacts:read",
  "contacts:write",
  "accounts:read",
  "accounts:write",
  "deals:read",
  "deals:write",
  "projects:read",
  "projects:write",
  "products:read",
  "products:write",
  "voice:read",
  "voice:write",
  "rag:read",
  "skills:read",
  "skills:write",
  "approvals:read",
  "approvals:write",
  "campaigns:read",
  "campaigns:write",
  "graph:write",
  "capture:write",
  "analysis:write",
  "decision:write",
] as const;

/**
 * Write scopes a voice session may carry. Everything else write-shaped —
 * entity writes, approvals:write, and the DB-SoT layer scopes
 * (graph/capture/analysis/decision:write) — is deliberately excluded
 * (cutover handoff §B6: the old full-allowlist mirror handed every voice
 * session write-everything, including graph:write).
 */
const VOICE_WRITE_ALLOW = new Set(["voice:write"]);

/** Narrow the grantable universe to the read-mostly voice bundle. */
function toVoiceScopes(allScopes: readonly string[]): string[] {
  return allScopes.filter((s) => s.endsWith(":read") || VOICE_WRITE_ALLOW.has(s));
}

async function resolveVoicePatScopes(
  sb: ReturnType<typeof createClient>,
): Promise<string[]> {
  const { data: scopeRows, error: scopeErr } = await sb.rpc("pat_allowed_scopes_list");
  const fromRpc = (Array.isArray(scopeRows) ? scopeRows : []).filter((x): x is string =>
    typeof x === "string"
  );
  if (!scopeErr && fromRpc.length > 0) {
    return toVoiceScopes(fromRpc);
  }
  console.warn(
    "[voice-token] pat_allowed_scopes_list unavailable; using fallback scopes",
    scopeErr?.message ?? "",
  );
  return toVoiceScopes(PAT_ALLOWED_SCOPES_FALLBACK);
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
    if (req.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, req, { status: 405 });

    const jwt = bearer(req);
    if (!jwt) return jsonResponse({ error: "missing_bearer" }, req, { status: 401 });

    const url = Deno.env.get("SUPABASE_URL");
    const anon = Deno.env.get("SUPABASE_ANON_KEY");
    if (!url || !anon) return jsonResponse({ error: "missing_env" }, req, { status: 500 });

    const sb = createClient(url, anon, {
      global: { headers: { Authorization: `Bearer ${jwt}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: u, error: ue } = await sb.auth.getUser(jwt);
    if (ue || !u.user) return jsonResponse({ error: "invalid_session" }, req, { status: 401 });

    const voiceScopes = await resolveVoicePatScopes(sb);
    if (voiceScopes.length === 0) {
      return jsonResponse({ error: "scopes_empty" }, req, { status: 500 });
    }

    const { data: listed, error: le } = await sb.rpc("list_api_tokens");
    if (le) throw le;
    const tokens = (listed ?? []) as { id: string; name: string; revoked_at: string | null }[];
    for (const t of tokens) {
      if (VOICE_TOKEN_NAMES.has(t.name) && !t.revoked_at) {
        const { error: re } = await sb.rpc("revoke_api_token", { p_id: t.id });
        if (re) console.error("[voice-token] revoke", re);
      }
    }

    const VOICE_PAT_NAME = "Voice agent session";

    const headerWs = req.headers.get("x-workspace")?.trim() ?? "";
    const issueArgs: {
      p_name: string;
      p_scopes: string[];
      p_ttl_preset: string;
      p_workspace_id?: string;
    } = {
      p_name: VOICE_PAT_NAME,
      p_scopes: voiceScopes,
      p_ttl_preset: "1h",
    };
    if (headerWs) issueArgs.p_workspace_id = headerWs;
    const { data: issued, error: ie } = await sb.rpc("issue_api_token", issueArgs);
    if (ie) throw ie;
    const row = Array.isArray(issued) ? issued[0] : issued as Record<string, unknown>;
    const pat = row?.out_token_plaintext ?? row?.token_plaintext;
    if (typeof pat !== "string" || !pat.startsWith("cbpat_")) {
      return jsonResponse({ error: "pat_issue_failed" }, req, { status: 500 });
    }

    const xaiKey = await getIntegrationSecretSvc("xai", "api_key");
    if (!xaiKey) return jsonResponse({ error: "missing_xai" }, req, { status: 500 });

    const secRes = await fetch("https://api.x.ai/v1/realtime/client_secrets", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${xaiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ expires_after: { seconds: 300 } }),
    });
    const raw = await secRes.text();
    if (!secRes.ok) {
      return jsonResponse({ error: "xai_client_secret_failed", detail: raw.slice(0, 800) }, req, { status: 502 });
    }
    let clientSecretPayload: unknown;
    try {
      clientSecretPayload = JSON.parse(raw);
    } catch {
      return jsonResponse({ error: "xai_bad_json" }, req, { status: 502 });
    }

    const skillCollectionId = Deno.env.get("XAI_SKILL_COLLECTION_ID") ?? "";

    return jsonResponse({
      client_secret: clientSecretPayload,
      pat,
      pat_name: VOICE_PAT_NAME,
      skill_collection_id: skillCollectionId,
    }, req);
  } catch (e) {
    console.error("[voice-token]", e);
    return jsonResponse({ error: "server_error", message: String(e) }, req, { status: 500 });
  }
});
