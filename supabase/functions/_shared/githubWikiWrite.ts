import { deployConfig } from "./integrationSecret.ts";
const GITHUB_OWNER = deployConfig("GITHUB_ORG", "your-org");
const GITHUB_REPO = "the private repo";
const GITHUB_REF = "main";
const API_BASE = "https://api.github.com";

export type WikiFileContent = {
  path: string;
  content: string;
  sha: string;
};

export type WikiCommitResult = {
  commit_sha: string;
  new_file_sha: string;
};

export type WikiMultiFileEntry = {
  path: string;
  content: string;
};

async function githubFetch(
  path: string,
  accessToken: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${accessToken}`);
  headers.set("Accept", "application/vnd.github+json");
  headers.set("X-GitHub-Api-Version", "2022-11-28");
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  return fetch(`${API_BASE}${path}`, { ...init, headers });
}

function encodeRepoPath(path: string): string {
  return path
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function decodeContent(data: { content?: string; encoding?: string }): string {
  if (!data.content) return "";
  if (data.encoding === "base64") {
    return new TextDecoder().decode(
      Uint8Array.from(atob(data.content.replace(/\n/g, "")), (c) => c.charCodeAt(0)),
    );
  }
  return data.content;
}

function encodeContent(content: string): string {
  return btoa(unescape(encodeURIComponent(content)));
}

/**
 * Probe whether the token can see the private wiki repo.
 * GitHub returns 404 (not 403) when a token lacks access — easy to misread as
 * "file missing". Call this before treating a contents 404 as a real miss.
 */
export async function assertWikiRepoAccess(accessToken: string): Promise<void> {
  const res = await githubFetch(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}`, accessToken);
  if (res.status === 404 || res.status === 403) {
    throw new Error(
      `github_repo_inaccessible:${GITHUB_OWNER}/${GITHUB_REPO}:` +
        `install_or_grant_Contents_RW_on_this_repo_then_reconnect_GitHub_in_Integrations`,
    );
  }
  if (!res.ok) {
    throw new Error(`github_repo_probe_failed:${res.status}:${(await res.text()).slice(0, 200)}`);
  }
}

export async function getWikiFile(
  path: string,
  accessToken: string,
): Promise<WikiFileContent> {
  const clean = path.replace(/^\//, "");
  const res = await githubFetch(
    `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeRepoPath(clean)}?ref=${GITHUB_REF}`,
    accessToken,
  );
  if (res.status === 404) {
    // Distinguish auth/install 404 from a true missing path.
    const repoRes = await githubFetch(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}`, accessToken);
    if (repoRes.status === 404 || repoRes.status === 403) {
      throw new Error(
        `github_repo_inaccessible:${GITHUB_OWNER}/${GITHUB_REPO}:` +
          `install_or_grant_Contents_RW_on_this_repo_then_reconnect_GitHub_in_Integrations`,
      );
    }
    throw new Error(`github_file_not_found:${clean}`);
  }
  if (!res.ok) throw new Error(`github_get_failed:${res.status}:${await res.text()}`);
  const data = await res.json() as { content?: string; encoding?: string; sha?: string };
  return {
    path: clean,
    content: decodeContent(data),
    sha: String(data.sha ?? ""),
  };
}

export async function putWikiFile(
  path: string,
  content: string,
  expectedSha: string,
  message: string,
  accessToken: string,
): Promise<WikiCommitResult> {
  const clean = path.replace(/^\//, "");
  const res = await githubFetch(
    `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeRepoPath(clean)}`,
    accessToken,
    {
      method: "PUT",
      body: JSON.stringify({
        message,
        content: encodeContent(content),
        sha: expectedSha,
        branch: GITHUB_REF,
      }),
    },
  );
  if (res.status === 409) throw new Error("github_sha_conflict");
  if (!res.ok) throw new Error(`github_put_failed:${res.status}:${await res.text()}`);
  const data = await res.json() as {
    commit?: { sha?: string };
    content?: { sha?: string };
  };
  return {
    commit_sha: String(data.commit?.sha ?? ""),
    new_file_sha: String(data.content?.sha ?? ""),
  };
}

export async function commitWikiFilesAtomic(
  files: WikiMultiFileEntry[],
  message: string,
  accessToken: string,
): Promise<WikiCommitResult> {
  if (files.length === 0) throw new Error("no_files_to_commit");

  const refRes = await githubFetch(
    `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/ref/heads/${GITHUB_REF}`,
    accessToken,
  );
  if (!refRes.ok) throw new Error(`github_ref_failed:${refRes.status}`);
  const refData = await refRes.json() as { object?: { sha?: string } };
  const baseCommitSha = refData.object?.sha;
  if (!baseCommitSha) throw new Error("github_ref_missing_sha");

  const commitRes = await githubFetch(
    `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/commits/${baseCommitSha}`,
    accessToken,
  );
  if (!commitRes.ok) throw new Error(`github_commit_failed:${commitRes.status}`);
  const commitData = await commitRes.json() as { tree?: { sha?: string } };
  const baseTreeSha = commitData.tree?.sha;
  if (!baseTreeSha) throw new Error("github_tree_missing_sha");

  const treeEntries: { path: string; mode: string; type: string; sha: string }[] = [];
  for (const file of files) {
    const blobRes = await githubFetch(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/blobs`, accessToken, {
      method: "POST",
      body: JSON.stringify({ content: file.content, encoding: "utf-8" }),
    });
    if (!blobRes.ok) throw new Error(`github_blob_failed:${blobRes.status}`);
    const blobData = await blobRes.json() as { sha?: string };
    if (!blobData.sha) throw new Error("github_blob_missing_sha");
    treeEntries.push({
      path: file.path.replace(/^\//, ""),
      mode: "100644",
      type: "blob",
      sha: blobData.sha,
    });
  }

  const treeRes = await githubFetch(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/trees`, accessToken, {
    method: "POST",
    body: JSON.stringify({ base_tree: baseTreeSha, tree: treeEntries }),
  });
  if (!treeRes.ok) throw new Error(`github_tree_failed:${treeRes.status}`);
  const treeData = await treeRes.json() as { sha?: string };
  if (!treeData.sha) throw new Error("github_new_tree_missing_sha");

  const newCommitRes = await githubFetch(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/commits`, accessToken, {
    method: "POST",
    body: JSON.stringify({
      message,
      tree: treeData.sha,
      parents: [baseCommitSha],
    }),
  });
  if (!newCommitRes.ok) throw new Error(`github_new_commit_failed:${newCommitRes.status}`);
  const newCommitData = await newCommitRes.json() as { sha?: string };
  if (!newCommitData.sha) throw new Error("github_new_commit_missing_sha");

  const updateRefRes = await githubFetch(
    `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/refs/heads/${GITHUB_REF}`,
    accessToken,
    {
      method: "PATCH",
      body: JSON.stringify({ sha: newCommitData.sha, force: false }),
    },
  );
  if (!updateRefRes.ok) throw new Error(`github_ref_update_failed:${updateRefRes.status}`);

  const headFile = files[files.length - 1];
  const headShaRes = await githubFetch(
    `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeRepoPath(headFile.path.replace(/^\//, ""))}?ref=${GITHUB_REF}`,
    accessToken,
  );
  let newFileSha = "";
  if (headShaRes.ok) {
    const headData = await headShaRes.json() as { sha?: string };
    newFileSha = String(headData.sha ?? "");
  }

  return { commit_sha: newCommitData.sha, new_file_sha: newFileSha };
}

export function buildUpdateCommitMessage(opts: {
  table: string;
  recordId: string;
  wikiPath: string;
  changedFields: string[];
  clearedFields: string[];
  userId: string;
}): string {
  const summary = `[actor:cockpit-ui] update-entity: ${opts.wikiPath}`;
  const payload = {
    schema: "1.0",
    timestamp: new Date().toISOString(),
    agent: "actor:cockpit-ui",
    action: "update-entity",
    stage: "n/a",
    source: { type: "manual", id: opts.recordId, date: new Date().toISOString().slice(0, 10) },
    entities_updated: [
      {
        type: `entity:${opts.table.replace(/s$/, "")}`,
        id: opts.recordId,
        changes: [...opts.changedFields, ...opts.clearedFields.map((f) => `cleared:${f}`)],
      },
    ],
    files_written: [opts.wikiPath],
    outcome: "pending",
    notes: `user_id=${opts.userId}`,
  };
  return `${summary}\n\n${JSON.stringify(payload, null, 2)}`;
}
