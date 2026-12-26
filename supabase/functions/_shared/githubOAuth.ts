import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { getIntegrationSecretSvc } from "./integrationSecret.ts";

export const GITHUB_AUTH = "https://github.com/login/oauth/authorize";
export const GITHUB_TOKEN = "https://github.com/login/oauth/access_token";
export const GITHUB_USER = "https://api.github.com/user";
export const GITHUB_DEFAULT_SCOPES = "repo read:user";

export type GithubAppCreds = {
  client_id: string;
  client_secret: string;
};

export type GithubTokenResponse = {
  access_token?: string;
  refresh_token?: string;
  scope?: string;
  expires_in?: number;
  token_type?: string;
};

export type GithubUser = {
  id: number;
  login: string;
};

export function githubDefaultScopes(): string {
  return (Deno.env.get("GITHUB_OAUTH_SCOPES") ?? GITHUB_DEFAULT_SCOPES).trim();
}

/** Resolver-backed (user/workspace/Vault -> env fallback); name kept for existing callers. */
export async function loadGithubAppCredsFromEnv(): Promise<GithubAppCreds> {
  const client_id = ((await getIntegrationSecretSvc("github", "oauth_client_id")) ?? "").trim();
  const client_secret = ((await getIntegrationSecretSvc("github", "oauth_client_secret")) ?? "").trim();
  if (!client_id || !client_secret) throw new Error("server_misconfig_github_client");
  return { client_id, client_secret };
}

export async function loadGithubAppCreds(_sb: SupabaseClient): Promise<GithubAppCreds> {
  return await loadGithubAppCredsFromEnv();
}

function parseScopeList(scope: string | undefined): string[] {
  if (!scope) return [];
  return scope.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
}

export function scopesFromTokenResponse(scope: string | undefined): string[] {
  return parseScopeList(scope);
}

async function postToken(
  form: URLSearchParams,
  signal: AbortSignal,
): Promise<GithubTokenResponse> {
  const r = await fetch(GITHUB_TOKEN, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Accept": "application/json",
    },
    body: form,
    signal,
  });
  const txt = await r.text();
  if (!r.ok) {
    throw new Error(`github_token_${r.status}:${txt.slice(0, 300)}`);
  }
  return JSON.parse(txt) as GithubTokenResponse;
}

export async function exchangeGithubCode(
  code: string,
  app: GithubAppCreds,
  redirectUri: string,
  signal: AbortSignal,
): Promise<GithubTokenResponse> {
  const form = new URLSearchParams({
    client_id: app.client_id,
    client_secret: app.client_secret,
    code,
    redirect_uri: redirectUri,
  });
  return await postToken(form, signal);
}

export async function refreshGithubAccessToken(
  refreshToken: string,
  app: GithubAppCreds,
  signal: AbortSignal,
): Promise<GithubTokenResponse> {
  const form = new URLSearchParams({
    client_id: app.client_id,
    client_secret: app.client_secret,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
  return await postToken(form, signal);
}

export async function fetchGithubUser(
  accessToken: string,
  signal: AbortSignal,
): Promise<GithubUser> {
  const r = await fetch(GITHUB_USER, {
    headers: {
      "Authorization": `Bearer ${accessToken}`,
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    signal,
  });
  const txt = await r.text();
  if (!r.ok) {
    throw new Error(`github_user_${r.status}:${txt.slice(0, 300)}`);
  }
  const j = JSON.parse(txt) as { id?: number; login?: string };
  const id = j.id;
  const login = (j.login ?? "").trim();
  if (typeof id !== "number" || !login) {
    throw new Error("github_user_invalid");
  }
  return { id, login };
}

export async function revokeGithubGrant(
  accessToken: string,
  app: GithubAppCreds,
  signal: AbortSignal,
): Promise<void> {
  const basic = btoa(`${app.client_id}:${app.client_secret}`);
  const r = await fetch(
    `https://api.github.com/applications/${encodeURIComponent(app.client_id)}/grant`,
    {
      method: "DELETE",
      headers: {
        "Authorization": `Basic ${basic}`,
        "Accept": "application/vnd.github+json",
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({ access_token: accessToken }),
      signal,
    },
  );
  if (!r.ok && r.status !== 404) {
    const txt = await r.text();
    console.error("[githubOAuth] revoke", r.status, txt.slice(0, 200));
  }
}
