/**
 * Derive working-agent attribution for a PR/branch from branch name + author.
 * Branch prefix wins over author (cloud agents open PRs under the operator's login).
 */

export function deriveAgent(
  headRef: string,
  authorLogin?: string | null,
  authorIsBot?: boolean,
): string {
  const ref = (headRef ?? "").trim();
  // Strip refs/heads/ if present
  const branch = ref.replace(/^refs\/heads\//, "");

  if (branch.startsWith("cursor/")) return "cursor";
  if (branch.startsWith("claude/")) return "claude";
  if (branch.startsWith("worktree-agent-")) return "drone";
  if (branch.startsWith("marketing-run/")) return "routine:marketing";
  if (branch.startsWith("briefs/")) return "routine:briefs";
  if (branch.startsWith("routine/")) return "routine";
  // meeting-ingest / meeting-cleanup are the 2026-07-25 renames of
  // extract-ready-meetings / daily-pipeline (meeting-pipeline swim-lanes build). Keep
  // matching the old prefixes too — pre-rename branches/PRs may still be open. Mirrors
  // apps/cockpit/lib/githubAgent.ts — keep both in sync.
  if (branch.startsWith("meeting-ingest")) return "routine:extract";
  if (branch.startsWith("extract-ready-meetings")) return "routine:extract";
  if (branch.startsWith("reschedule-sweep")) return "routine:reschedule";
  if (branch.startsWith("questions-digest")) return "routine:questions-digest";
  if (branch.startsWith("meeting-cleanup")) return "routine:daily-pipeline";
  if (branch.startsWith("daily-pipeline")) return "routine:daily-pipeline";

  if (authorIsBot) {
    const login = (authorLogin ?? "").toLowerCase();
    if (login.includes("cursor")) return "cursor";
    return "bot";
  }

  return "human";
}
