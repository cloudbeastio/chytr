/**
 * record-update: Cockpit UI → GitHub wiki entity file + fast Postgres mirror.
 * Auth: valid user JWT (any logged-in Cockpit user). Deploy with verify_jwt=false.
 */

import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { isOAuthClientToken, OAUTH_CLIENT_TOKEN_REJECTED } from "../_shared/userAuth.ts";
import {
  patchEntityMarkdown,
  type EntityKind,
  type PatchFields,
} from "../_shared/entityMdPatch.ts";
import {
  assertWikiRepoAccess,
  buildUpdateCommitMessage,
  commitWikiFilesAtomic,
  getWikiFile,
  putWikiFile,
  type WikiMultiFileEntry,
} from "../_shared/githubWikiWrite.ts";
import { getGithubAccessTokenForUser } from "../_shared/githubUserToken.ts";
import {
  applyRecordUpdate,
  buildDbPatch,
  loadRecordRow,
  parseRecordTable,
  resolveWikiPath,
  resolveWikiPathForRecordId,
  slugFromWikiPath,
  tableToKind,
  WIKI_SYNC_JSON_COL,
  type RecordTable,
  type SvcClient,
} from "../_shared/recordUpdateApply.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const PREVIEW_MAX = 4000;

const FK_FIELDS: Partial<Record<EntityKind, string[]>> = {
  contact: ["account_id"],
  deal: ["account_id"],
  project: ["account_id", "deal_id", "client_account_id"],
};

type RequestBody = {
  table?: string;
  id?: string;
  fields?: PatchFields;
  expected_file_sha?: string;
  dry_run?: boolean;
};

type SecondFilePatch = {
  path: string;
  content: string;
  sha: string;
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function truncatePreview(markdown: string): string {
  if (markdown.length <= PREVIEW_MAX) return markdown;
  return `${markdown.slice(0, PREVIEW_MAX)}\n\n… [truncated]`;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function titleCaseSlug(slug: string): string {
  return slug
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function patchRelatedEntityLink(
  markdown: string,
  entityDir: "contacts" | "deals",
  slug: string,
  displayName: string,
  relLabel: string,
  action: "add" | "remove",
): string {
  const lineRe = new RegExp(
    `\\]\\((?:\\.\\./)*(?:entities/)?${entityDir}/${escapeRe(slug)}\\.md\\)`,
    "gi",
  );
  const sectionRe = /^##\s+Related Entities\s*$/im;
  const match = sectionRe.exec(markdown);

  if (action === "remove") {
    if (!match) return markdown;
    const start = match.index + match[0].length;
    const nextHeading = /^##\s+/m.exec(markdown.slice(start));
    const end = nextHeading ? start + nextHeading.index : markdown.length;
    const sectionBody = markdown.slice(start, end);
    const lines = sectionBody.split("\n").filter((l) => {
      if (!l.trim()) return false;
      return !new RegExp(lineRe.source, "i").test(l);
    });
    const newSection = lines.length ? `\n${lines.join("\n")}\n` : "\n";
    return `${markdown.slice(0, start)}${newSection}${markdown.slice(end)}`;
  }

  const link = `- [${displayName}](../${entityDir}/${slug}.md) — ${relLabel}`;
  if (!match) {
    const h1End = markdown.search(/^#\s+/m);
    const insertAt = h1End >= 0 ? markdown.indexOf("\n", h1End) + 1 : 0;
    return `${markdown.slice(0, insertAt)}\n## Related Entities\n${link}\n${markdown.slice(insertAt)}`;
  }

  const start = match.index + match[0].length;
  const nextHeading = /^##\s+/m.exec(markdown.slice(start));
  const end = nextHeading ? start + nextHeading.index : markdown.length;
  const sectionBody = markdown.slice(start, end);
  const lines = sectionBody.split("\n").filter((l) => {
    if (!l.trim()) return false;
    return !new RegExp(lineRe.source, "i").test(l);
  });
  lines.unshift(link);
  return `${markdown.slice(0, start)}\n${lines.join("\n")}\n${markdown.slice(end)}`;
}

async function resolveFkTarget(
  svc: SvcClient,
  fkTable: RecordTable,
  raw: unknown,
): Promise<{ id: string | null; wikiPath: string | null; slug: string | null }> {
  if (raw == null) return { id: null, wikiPath: null, slug: null };

  if (typeof raw === "object" && raw !== null) {
    const o = raw as Record<string, unknown>;
    if (typeof o.id === "string") {
      const wikiPath = await resolveWikiPathForRecordId(svc, fkTable, o.id);
      return {
        id: o.id,
        wikiPath,
        slug: wikiPath ? slugFromWikiPath(wikiPath) : null,
      };
    }
    const slugKey = fkTable === "deals" ? "deal_slug" : "account_slug";
    if (typeof o[slugKey] === "string" || typeof o.slug === "string") {
      const slug = String(o[slugKey] ?? o.slug).toLowerCase();
      const dir = fkTable === "deals" ? "deals" : "accounts";
      const wikiPath = `entities/${dir}/${slug}.md`;
      const id = await findRecordIdByWikiPath(svc, fkTable, wikiPath);
      return { id, wikiPath: id ? wikiPath : null, slug };
    }
  }

  const s = String(raw).trim();
  if (/^[0-9a-f-]{36}$/i.test(s)) {
    const wikiPath = await resolveWikiPathForRecordId(svc, fkTable, s);
    return { id: s, wikiPath, slug: wikiPath ? slugFromWikiPath(wikiPath) : null };
  }

  // Bare wiki slug or path → resolve via source_path
  const base = s.split("/").pop() ?? s;
  const slug = base.replace(/\.md$/i, "").toLowerCase();
  if (!slug || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
    return { id: null, wikiPath: null, slug: null };
  }
  const dir = fkTable === "deals" ? "deals" : "accounts";
  const wikiPath = `entities/${dir}/${slug}.md`;
  const id = await findRecordIdByWikiPath(svc, fkTable, wikiPath);
  return { id, wikiPath: id ? wikiPath : null, slug };
}

async function findRecordIdByWikiPath(
  svc: SvcClient,
  table: RecordTable,
  wikiPath: string,
): Promise<string | null> {
  const encoded = encodeURIComponent(wikiPath);
  const col = WIKI_SYNC_JSON_COL[table];
  const rows = await svc.get(
    `${table}?select=id&${col}->wiki_sync->>source_path=eq.${encoded}&limit=1`,
  );
  if (rows[0]) return String((rows[0] as { id: string }).id);
  return null;
}

async function buildFkSecondFiles(
  svc: SvcClient,
  kind: EntityKind,
  row: Record<string, unknown>,
  fields: PatchFields,
  changedFields: string[],
  clearedFields: string[],
  accessToken: string,
): Promise<{ files: SecondFilePatch[]; errors: string[] }> {
  const fkFields = FK_FIELDS[kind] ?? [];
  const touchedFk = fkFields.filter((f) => changedFields.includes(f) || clearedFields.includes(f));
  if (touchedFk.length === 0) return { files: [], errors: [] };

  const errors: string[] = [];
  const files: SecondFilePatch[] = [];
  const sourceSlug = slugFromWikiPath(resolveWikiPath(row) ?? "");
  const sourceName = String(row.full_name ?? row.name ?? titleCaseSlug(sourceSlug));

  for (const fkField of touchedFk) {
    if (kind === "contact" && fkField === "account_id") {
      const oldId = row.account_id ? String(row.account_id) : null;
      const newTarget = await resolveFkTarget(svc, "accounts", fields.account_id);
      if (fields.account_id != null && !newTarget.wikiPath) {
        errors.push("account_id target has no wiki source_path");
        continue;
      }

      if (oldId && oldId !== newTarget.id) {
        const oldPath = await resolveWikiPathForRecordId(svc, "accounts", oldId);
        if (oldPath) {
          const oldFile = await getWikiFile(oldPath, accessToken);
          files.push({
            path: oldPath,
            sha: oldFile.sha,
            content: patchRelatedEntityLink(
              oldFile.content,
              "contacts",
              sourceSlug,
              sourceName,
              "contact",
              "remove",
            ),
          });
        }
      }

      if (newTarget.wikiPath && newTarget.slug) {
        const existing = files.find((f) => f.path === newTarget.wikiPath);
        const base = existing ?? await getWikiFile(newTarget.wikiPath, accessToken);
        const content = patchRelatedEntityLink(
          existing?.content ?? base.content,
          "contacts",
          sourceSlug,
          sourceName,
          "contact",
          "add",
        );
        if (existing) {
          existing.content = content;
        } else {
          files.push({ path: newTarget.wikiPath, sha: base.sha, content });
        }
      }
      continue;
    }

    if (kind === "deal" && fkField === "account_id") {
      const oldId = row.account_id ? String(row.account_id) : null;
      const newTarget = await resolveFkTarget(svc, "accounts", fields.account_id);
      if (fields.account_id != null && !newTarget.wikiPath) {
        errors.push("account_id target has no wiki source_path");
        continue;
      }

      if (oldId && oldId !== newTarget.id) {
        const oldPath = await resolveWikiPathForRecordId(svc, "accounts", oldId);
        if (oldPath) {
          const oldFile = await getWikiFile(oldPath, accessToken);
          files.push({
            path: oldPath,
            sha: oldFile.sha,
            content: patchRelatedEntityLink(
              oldFile.content,
              "deals",
              sourceSlug,
              sourceName,
              "associated deal",
              "remove",
            ),
          });
        }
      }

      if (newTarget.wikiPath && newTarget.slug) {
        const existing = files.find((f) => f.path === newTarget.wikiPath);
        const base = existing ?? await getWikiFile(newTarget.wikiPath, accessToken);
        const content = patchRelatedEntityLink(
          existing?.content ?? base.content,
          "deals",
          sourceSlug,
          sourceName,
          "associated deal",
          "add",
        );
        if (existing) existing.content = content;
        else files.push({ path: newTarget.wikiPath, sha: base.sha, content });
      }
      continue;
    }

    if (kind === "project") {
      errors.push(`multi-file FK patch for project.${fkField} not yet implemented`);
    }
  }

  return { files, errors };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const SUPABASE_URL = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
  const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
    Deno.env.get("SUPABASE_SECRET_KEY") ??
    "";
  const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ??
    Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ??
    "";

  if (!SUPABASE_URL || !SERVICE_ROLE) return json({ error: "missing_env" }, 500);

  const authHeader = req.headers.get("authorization") ?? "";
  const userToken = authHeader.replace(/^bearer\s+/i, "").trim();
  if (!userToken) return json({ error: "unauthorized" }, 401);

  const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${userToken}` },
  });
  if (!userRes.ok) return json({ error: "unauthorized" }, 401);
  const user = await userRes.json() as { id?: string };
  const userId = user?.id;
  if (!userId) return json({ error: "unauthorized" }, 401);
  // H8: OAuth-client (MCP connector) tokens are valid user JWTs but must not be
  // honoured as a first-party session here (this endpoint writes with the
  // service role + the user's GitHub token) — see ../_shared/userAuth.ts.
  if (isOAuthClientToken(userToken)) return json(OAUTH_CLIENT_TOKEN_REJECTED, 403);

  const svcSb = createClient(SUPABASE_URL, SERVICE_ROLE, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let githubAccessToken: string;
  try {
    const gh = await getGithubAccessTokenForUser(svcSb, userId);
    githubAccessToken = gh.accessToken;
    await assertWikiRepoAccess(githubAccessToken);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === "github_not_connected") {
      return json({ error: "github_not_connected" }, 403);
    }
    if (msg.startsWith("github_repo_inaccessible:")) {
      return json({ error: msg }, 403);
    }
    console.error(JSON.stringify({ evt: "record_update_github_token", error: msg }));
    return json({ error: "github_token_failed" }, 500);
  }

  let body: RequestBody;
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const table = parseRecordTable(body.table ?? "");
  const recordId = body.id?.trim();
  const fields = body.fields ?? {};
  const dryRun = body.dry_run === true;

  if (!table || !recordId) return json({ error: "table and id are required" }, 400);
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) {
    return json({ error: "fields object required" }, 400);
  }

  const svcHeaders = {
    apikey: SERVICE_ROLE,
    Authorization: `Bearer ${SERVICE_ROLE}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };

  const svc: SvcClient = {
    async get(path: string): Promise<unknown[]> {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: svcHeaders });
      if (!r.ok) throw new Error(`GET ${path}: HTTP ${r.status} ${await r.text()}`);
      return r.json() as Promise<unknown[]>;
    },
    async patch(path: string, data: Record<string, unknown>): Promise<void> {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
        method: "PATCH",
        headers: { ...svcHeaders, Prefer: "return=minimal" },
        body: JSON.stringify(data),
      });
      if (!r.ok) throw new Error(`PATCH ${path}: HTTP ${r.status} ${await r.text()}`);
    },
  };

  try {
    const row = await loadRecordRow(svc, table, recordId);
    if (!row) return json({ error: "not_found" }, 404);

    const wikiPath = resolveWikiPath(row);
    if (!wikiPath) return json({ error: "no_wiki_source_path" }, 422);

    const wikiFile = await getWikiFile(wikiPath, githubAccessToken);
    if (body.expected_file_sha && body.expected_file_sha !== wikiFile.sha) {
      return json({ error: "sha_mismatch", expected: body.expected_file_sha, actual: wikiFile.sha }, 409);
    }

    const kind = tableToKind(table);
    const patchResult = patchEntityMarkdown(kind, wikiFile.content, fields, { updatedBy: userId });

    if (patchResult.errors.length > 0) {
      return json({ error: "patch_failed", details: patchResult.errors }, 400);
    }

    if (
      patchResult.changedFields.length === 0 &&
      patchResult.clearedFields.length === 0
    ) {
      return json({ ok: true, noop: true, wiki_path: wikiPath, file_sha: wikiFile.sha });
    }

    const fkSecond = await buildFkSecondFiles(
      svc,
      kind,
      row,
      fields,
      patchResult.changedFields,
      patchResult.clearedFields,
      githubAccessToken,
    );
    if (fkSecond.errors.length > 0) {
      return json({ error: "fk_patch_failed", details: fkSecond.errors }, 400);
    }

    if (dryRun) {
      return json({
        ok: true,
        dry_run: true,
        markdown_preview: truncatePreview(patchResult.markdown),
        clearedFields: patchResult.clearedFields,
        changedFields: patchResult.changedFields,
        file_sha: wikiFile.sha,
        wiki_path: wikiPath,
        second_files: fkSecond.files.map((f) => f.path),
      });
    }

    const commitMessage = buildUpdateCommitMessage({
      table,
      recordId,
      wikiPath,
      changedFields: patchResult.changedFields,
      clearedFields: patchResult.clearedFields,
      userId,
    });

    let commitSha: string;
    let newFileSha: string;

    if (fkSecond.files.length === 0) {
      const result = await putWikiFile(
        wikiPath,
        patchResult.markdown,
        wikiFile.sha,
        commitMessage,
        githubAccessToken,
      );
      commitSha = result.commit_sha;
      newFileSha = result.new_file_sha;
    } else {
      const entries: WikiMultiFileEntry[] = [
        { path: wikiPath, content: patchResult.markdown },
        ...fkSecond.files.map((f) => ({ path: f.path, content: f.content })),
      ];
      const result = await commitWikiFilesAtomic(entries, commitMessage, githubAccessToken);
      commitSha = result.commit_sha;
      const refreshed = await getWikiFile(wikiPath, githubAccessToken);
      newFileSha = refreshed.sha;
    }

    // Resolve FK slug objects → UUIDs for Postgres (wiki patch already used slugs)
    const dbFields: Record<string, unknown> = { ...fields };
    for (const fk of ["account_id", "deal_id", "client_account_id"] as const) {
      if (!(fk in dbFields) || dbFields[fk] == null) continue;
      const fkTable: RecordTable =
        fk === "deal_id" ? "deals" : "accounts";
      const resolved = await resolveFkTarget(svc, fkTable, dbFields[fk]);
      dbFields[fk] = resolved.id;
    }

    const dbPatch = buildDbPatch(
      table,
      row,
      dbFields,
      patchResult.changedFields,
      patchResult.clearedFields,
    );
    const record = await applyRecordUpdate(svc, table, recordId, dbPatch);

    return json({
      ok: true,
      commit_sha: commitSha,
      new_file_sha: newFileSha,
      wiki_path: wikiPath,
      record,
      clearedFields: patchResult.clearedFields,
      changedFields: patchResult.changedFields,
      multi_file: fkSecond.files.length > 0,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === "github_sha_conflict") return json({ error: "sha_mismatch" }, 409);
    if (msg === "github_not_connected") return json({ error: "github_not_connected" }, 403);
    console.error(JSON.stringify({ evt: "record_update_error", error: msg }));
    return json({ error: msg }, 500);
  }
});
