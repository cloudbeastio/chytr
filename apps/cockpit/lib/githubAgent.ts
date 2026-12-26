/** Agent attribution for GitHub PRs/branches — mirrors backend `agent` column derivation. */

export function deriveAgent(
  headRef: string,
  authorLogin?: string | null,
  authorIsBot?: boolean,
): string {
  const ref = headRef || "";
  const login = (authorLogin || "").toLowerCase();

  if (ref.startsWith("cursor/")) return "cursor";
  if (ref.startsWith("claude/")) return "claude";
  if (ref.startsWith("worktree-agent-")) return "drone";
  if (ref.startsWith("marketing-run/")) return "routine:marketing";
  if (ref.startsWith("briefs/")) return "routine:briefs";
  if (ref.startsWith("routine/")) return "routine";
  // meeting-ingest / meeting-cleanup are the 2026-07-25 renames of
  // extract-ready-meetings / daily-pipeline (meeting-pipeline swim-lanes build). Keep
  // matching the old prefixes too — pre-rename branches/PRs may still be open.
  if (ref.startsWith("meeting-ingest")) return "routine:extract";
  if (ref.startsWith("extract-ready-meetings")) return "routine:extract";
  if (ref.startsWith("reschedule-sweep")) return "routine:reschedule";
  if (ref.startsWith("questions-digest")) return "routine:questions-digest";
  if (ref.startsWith("meeting-cleanup")) return "routine:daily-pipeline";
  if (ref.startsWith("daily-pipeline")) return "routine:daily-pipeline";

  if (authorIsBot && login.includes("cursor")) return "cursor";
  if (authorIsBot) return "bot";
  return "human";
}

const AGENT_LABELS: Record<string, string> = {
  cursor: "Cursor",
  claude: "Claude",
  drone: "Drone",
  bot: "Bot",
  human: "Human",
  routine: "Routine",
  "routine:marketing": "Routine · marketing",
  "routine:briefs": "Routine · briefs",
  "routine:extract": "Routine · meeting-ingest (was extract)",
  "routine:reschedule": "Routine · reschedule",
  "routine:questions-digest": "Routine · questions-digest",
  "routine:daily-pipeline": "Routine · meeting-cleanup (was daily-pipeline)",
};

export function agentChipLabel(agent: string): string {
  if (AGENT_LABELS[agent]) return AGENT_LABELS[agent];
  if (agent.startsWith("routine:")) {
    return `Routine · ${agent.slice("routine:".length)}`;
  }
  return agent;
}

export function agentChipClass(agent: string): string {
  if (agent === "cursor") return "chip-CB";
  if (agent === "claude") return "chip-shared";
  if (agent === "drone") return "chip-LD";
  if (agent.startsWith("routine")) return "chip-warn";
  if (agent === "bot" || agent === "human") return "chip-off";
  return "";
}
