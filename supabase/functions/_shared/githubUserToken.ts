import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  loadGithubAppCreds,
  refreshGithubAccessToken,
} from "./githubOAuth.ts";

const TOKEN_TIMEOUT_MS = 20_000;

type GithubConnectionRow = {
  connection_id?: string;
  id?: string;
  account_login?: string;
  account_email?: string;
  metadata?: Record<string, unknown> | null;
};

function connectionId(row: GithubConnectionRow): string {
  return String(row.connection_id ?? row.id ?? "").trim();
}

function connectionLogin(row: GithubConnectionRow): string {
  return String(row.account_login ?? row.account_email ?? "").trim();
}

function tokenKind(metadata: Record<string, unknown> | null | undefined): string {
  const k = metadata?.token_kind;
  return typeof k === "string" ? k : "";
}

export async function getGithubAccessTokenForUser(
  svc: SupabaseClient,
  userId: string,
): Promise<{ accessToken: string; connectionId: string; login: string }> {
  const { data: connData, error: connErr } = await svc.rpc(
    "integration_get_github_connection_for_user",
    { p_user_id: userId },
  );
  if (connErr) throw new Error(`github_connection_rpc_failed:${connErr.message}`);

  const row = (Array.isArray(connData) ? connData[0] : connData) as GithubConnectionRow | null;
  const cid = row ? connectionId(row) : "";
  const login = row ? connectionLogin(row) : "";
  if (!cid) throw new Error("github_not_connected");

  const { data: stored, error: tokErr } = await svc.rpc("integration_get_github_token", {
    p_connection_id: cid,
  });
  if (tokErr) throw new Error(`github_token_rpc_failed:${tokErr.message}`);
  const token = typeof stored === "string" ? stored.trim() : "";
  if (!token) throw new Error("github_not_connected");

  const kind = tokenKind(row?.metadata);
  if (kind === "access") {
    return { accessToken: token, connectionId: cid, login };
  }
  if (kind === "refresh" || kind === "") {
    const app = await loadGithubAppCreds(svc);
    const aborter = new AbortController();
    const to = setTimeout(() => aborter.abort(), TOKEN_TIMEOUT_MS);
    try {
      const refreshed = await refreshGithubAccessToken(token, app, aborter.signal);
      if (!refreshed.access_token) throw new Error("github_refresh_no_access");
      if (refreshed.refresh_token && refreshed.refresh_token !== token) {
        const { error: ue } = await svc.rpc("integration_update_github_token", {
          p_connection_id: cid,
          p_token: refreshed.refresh_token,
        });
        if (ue) throw new Error(`github_refresh_persist_failed:${ue.message}`);
      }
      return {
        accessToken: refreshed.access_token,
        connectionId: cid,
        login,
      };
    } finally {
      clearTimeout(to);
    }
  }

  throw new Error("github_not_connected");
}
