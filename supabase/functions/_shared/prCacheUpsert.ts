// T####### B6 — one upsert path for public.github_pull_requests, shared by github-webhook
// and github-repo-status. Dependency-free so Node can import it directly in tests.
//
// merge_commit_sha is what lets the DB trigger (github_pull_requests_merged_gate_facts)
// put merge_sha on a task's PR-gate facts. Edge functions and migrations land in the same
// merge-triggered deploy, in no guaranteed order: if the column is not there yet the
// upsert is retried without it, so the PR cache never stops updating.

export type PrCacheClient = {
  from(table: string): {
    upsert(
      row: Record<string, unknown>,
      opts: { onConflict: string },
    ): PromiseLike<{ error: { message: string } | null }>;
  };
};

/** GitHub sends merge_commit_sha on open PRs too (a test-merge ref). Keep it only once merged. */
export function mergeCommitSha(
  state: string,
  pr: { merge_commit_sha?: unknown },
): string | null {
  if (state !== "merged") return null;
  const sha = typeof pr.merge_commit_sha === "string" ? pr.merge_commit_sha.trim().toLowerCase() : "";
  return /^[0-9a-f]{7,40}$/.test(sha) ? sha : null;
}

export async function upsertPrCacheRow(
  svc: PrCacheClient,
  row: Record<string, unknown>,
): Promise<{ error: { message: string } | null; droppedMergeSha: boolean }> {
  const opts = { onConflict: "repo_full_name,number" };
  const first = await svc.from("github_pull_requests").upsert(row, opts);
  if (!first.error || !("merge_commit_sha" in row) || !/merge_commit_sha/i.test(first.error.message)) {
    return { error: first.error, droppedMergeSha: false };
  }
  const { merge_commit_sha: _dropped, ...rest } = row;
  const second = await svc.from("github_pull_requests").upsert(rest, opts);
  return { error: second.error, droppedMergeSha: true };
}
