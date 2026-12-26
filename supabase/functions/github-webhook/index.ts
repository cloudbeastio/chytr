/**
 * github-webhook — GitHub App webhook receiver for Pending PRs cache.
 * Verifies X-Hub-Signature-256 HMAC; patches github_repos / github_pull_requests /
 * github_branches. Deploy with --no-verify-jwt (GitHub has no user JWT).
 */

import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { deriveAgent } from "../_shared/githubAgentAttribution.ts";
import { mergeCommitSha, upsertPrCacheRow, type PrCacheClient } from "../_shared/prCacheUpsert.ts";
import { getIntegrationSecretSvc } from "../_shared/integrationSecret.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, content-type, apikey, x-client-info, x-hub-signature-256, x-github-event, x-github-delivery",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function hexFromBuffer(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time hex string compare (WebCrypto timingSafe pattern). */
function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const aBytes = new TextEncoder().encode(a);
  const bBytes = new TextEncoder().encode(b);
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i]! ^ bBytes[i]!;
  }
  return diff === 0;
}

async function verifyHubSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string,
): Promise<boolean> {
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) return false;
  const provided = signatureHeader.slice("sha256=".length).toLowerCase();
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(rawBody),
  );
  const expected = hexFromBuffer(mac);
  return timingSafeEqualHex(expected, provided);
}

type Svc = ReturnType<typeof createClient>;

type RepoPayload = {
  full_name?: string;
  name?: string;
  private?: boolean;
  archived?: boolean;
  default_branch?: string;
  html_url?: string;
  owner?: { login?: string };
};

async function upsertRepo(svc: Svc, repo: RepoPayload): Promise<string | null> {
  const fullName = repo.full_name?.trim();
  if (!fullName) return null;
  const owner = repo.owner?.login ?? fullName.split("/")[0] ?? "";
  const name = repo.name ?? fullName.split("/")[1] ?? "";
  const row = {
    full_name: fullName,
    owner,
    name,
    private: repo.private ?? true,
    archived: repo.archived ?? false,
    default_branch: repo.default_branch ?? "main",
    html_url: repo.html_url ?? `https://github.com/${fullName}`,
    synced_at: new Date().toISOString(),
  };
  const { error } = await svc.from("github_repos").upsert(row, { onConflict: "full_name" });
  if (error) throw new Error(`upsert_repo:${error.message}`);
  return fullName;
}

async function handlePullRequest(
  svc: Svc,
  payload: Record<string, unknown>,
): Promise<void> {
  const repo = payload.repository as RepoPayload | undefined;
  const pr = payload.pull_request as Record<string, unknown> | undefined;
  if (!repo || !pr) return;

  const fullName = await upsertRepo(svc, repo);
  if (!fullName) return;

  const user = pr.user as { login?: string; type?: string } | undefined;
  const head = pr.head as { ref?: string } | undefined;
  const base = pr.base as { ref?: string } | undefined;
  const sender = payload.sender as { login?: string } | undefined;
  const authorLogin = user?.login ?? sender?.login ?? null;
  const authorIsBot = user?.type === "Bot";
  const headRef = head?.ref ?? "";
  const merged = pr.merged === true;
  const action = String(payload.action ?? "");
  let state = "open";
  if (action === "closed" || pr.state === "closed") {
    state = merged ? "merged" : "closed";
  } else if (pr.state === "open") {
    state = "open";
  }

  const row = {
    repo_full_name: fullName,
    number: Number(pr.number),
    title: String(pr.title ?? ""),
    author_login: authorLogin,
    author_is_bot: authorIsBot,
    head_ref: headRef,
    base_ref: base?.ref ?? "main",
    is_draft: pr.draft === true,
    state,
    agent: deriveAgent(headRef, authorLogin, authorIsBot),
    html_url: String(pr.html_url ?? `https://github.com/${fullName}/pull/${pr.number}`),
    github_updated_at: pr.updated_at
      ? new Date(String(pr.updated_at)).toISOString()
      : null,
    created_at: pr.created_at ? new Date(String(pr.created_at)).toISOString() : null,
    merged_at: pr.merged_at ? new Date(String(pr.merged_at)).toISOString() : null,
    // T####### B6: the DB trigger copies this onto the task's PR-gate facts on merge.
    merge_commit_sha: mergeCommitSha(state, pr),
    synced_at: new Date().toISOString(),
  };

  const { error } = await upsertPrCacheRow(svc as unknown as PrCacheClient, row);
  if (error) throw new Error(`upsert_pr:${error.message}`);
}

async function handlePush(
  svc: Svc,
  payload: Record<string, unknown>,
): Promise<void> {
  const repo = payload.repository as RepoPayload | undefined;
  const ref = String(payload.ref ?? "");
  if (!repo || !ref.startsWith("refs/heads/")) return; // skip tags

  const fullName = await upsertRepo(svc, repo);
  if (!fullName) return;

  const branch = ref.replace(/^refs\/heads\//, "");
  const headCommit = payload.head_commit as { timestamp?: string } | undefined;
  const defaultBranch = repo.default_branch ?? "main";
  const row = {
    repo_full_name: fullName,
    name: branch,
    is_default: branch === defaultBranch,
    last_commit_at: headCommit?.timestamp
      ? new Date(headCommit.timestamp).toISOString()
      : new Date().toISOString(),
    agent: deriveAgent(branch),
    synced_at: new Date().toISOString(),
  };
  const { error } = await svc.from("github_branches").upsert(row, {
    onConflict: "repo_full_name,name",
  });
  if (error) throw new Error(`upsert_branch_push:${error.message}`);
}

async function handleCreateDelete(
  svc: Svc,
  event: string,
  payload: Record<string, unknown>,
): Promise<void> {
  if (payload.ref_type !== "branch") return;
  const repo = payload.repository as RepoPayload | undefined;
  const branch = String(payload.ref ?? "");
  if (!repo || !branch) return;

  const fullName = await upsertRepo(svc, repo);
  if (!fullName) return;

  if (event === "delete") {
    const { error } = await svc
      .from("github_branches")
      .delete()
      .eq("repo_full_name", fullName)
      .eq("name", branch);
    if (error) throw new Error(`delete_branch:${error.message}`);
    return;
  }

  const defaultBranch = repo.default_branch ?? "main";
  const row = {
    repo_full_name: fullName,
    name: branch,
    is_default: branch === defaultBranch,
    agent: deriveAgent(branch),
    synced_at: new Date().toISOString(),
  };
  const { error } = await svc.from("github_branches").upsert(row, {
    onConflict: "repo_full_name,name",
  });
  if (error) throw new Error(`upsert_branch_create:${error.message}`);
}

async function handleRepositoryEvent(
  svc: Svc,
  event: string,
  payload: Record<string, unknown>,
): Promise<void> {
  if (event === "installation_repositories") {
    const added = (payload.repositories_added ?? []) as RepoPayload[];
    const removed = (payload.repositories_removed ?? []) as Array<{ full_name?: string }>;
    for (const r of added) {
      await upsertRepo(svc, r);
    }
    for (const r of removed) {
      const fn = r.full_name?.trim();
      if (!fn) continue;
      const { error } = await svc.from("github_repos").delete().eq("full_name", fn);
      if (error) throw new Error(`delete_repo:${error.message}`);
    }
    return;
  }

  // repository event
  const action = String(payload.action ?? "");
  const repo = payload.repository as RepoPayload | undefined;
  if (!repo?.full_name) return;
  if (action === "deleted" || action === "archived") {
    if (action === "deleted") {
      const { error } = await svc.from("github_repos").delete().eq("full_name", repo.full_name);
      if (error) throw new Error(`delete_repo:${error.message}`);
    } else {
      await upsertRepo(svc, { ...repo, archived: true });
    }
    return;
  }
  await upsertRepo(svc, repo);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const SUPABASE_URL = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
  const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
    Deno.env.get("SUPABASE_SECRET_KEY") ?? "";
  const WEBHOOK_SECRET = (await getIntegrationSecretSvc("github", "webhook_secret")) ?? "";

  if (!SUPABASE_URL || !SERVICE_ROLE) {
    return json({ error: "missing_env" }, 500);
  }
  if (!WEBHOOK_SECRET) {
    return json({ error: "server_misconfig_github_webhook_secret" }, 500);
  }

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return json({ error: `body_read_failed:${msg}` }, 400);
  }

  const sig = req.headers.get("x-hub-signature-256");
  let valid = false;
  try {
    valid = await verifyHubSignature(rawBody, sig, WEBHOOK_SECRET);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(JSON.stringify({ evt: "webhook_sig_error", error: msg }));
    return json({ error: "signature_verify_failed" }, 401);
  }
  if (!valid) return json({ error: "unauthorized" }, 401);

  const event = req.headers.get("x-github-event") ?? "";
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const svc = createClient(SUPABASE_URL, SERVICE_ROLE, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    switch (event) {
      case "pull_request":
        await handlePullRequest(svc, payload);
        break;
      case "push":
        await handlePush(svc, payload);
        break;
      case "create":
      case "delete":
        await handleCreateDelete(svc, event, payload);
        break;
      case "installation_repositories":
      case "repository":
        await handleRepositoryEvent(svc, event, payload);
        break;
      default:
        return json({ ok: true, ignored: event });
    }
    return json({ ok: true, event });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(JSON.stringify({ evt: "github_webhook_error", event, error: msg }));
    // Still 200 when possible? Spec says respond 200 fast for handled events;
    // on DB failure return 500 so GitHub retries.
    return json({ error: msg }, 500);
  }
});
