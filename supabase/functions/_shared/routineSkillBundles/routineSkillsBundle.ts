import { CB_ACTIVITY_PROCESS_BUNDLED_SKILL } from "./cbActivityProcessBundledSkill.ts";
import { CB_ACTIVITY_CLASSIFIER_REPO_SKILL } from "./cbActivityClassifierRepoSkill.ts";

/**
 * Routine skills whose canonical source is THIS repo (`(internal agent config)`),
 * bundled at deploy by scripts/gen-routine-skill-bundle.mjs. readSkillContent returns
 * these WITHOUT a GitHub fetch — the deploy itself is the version pin (T#######: the
 * cb-routines repo is unreadable from the edge, so every fetch 404'd to a stub).
 */
export function repoLocalRoutineSkillOrNull(slug: string): string | null {
  if (slug === "cb-activity-classifier") return CB_ACTIVITY_CLASSIFIER_REPO_SKILL;
  return null;
}

/** Provenance label recorded in decisions.prompt_pins for a repo-local skill. */
export const REPO_LOCAL_SKILL_REPO = "your-org/your-repo";

/** Fallback when GitHub lacks skills/cb-activity-classifier/SKILL.md */
export const CB_ACTIVITY_CLASSIFIER_BUNDLED_SKILL = `# Routine: cb-activity-classifier (Stage 1)

Classify each activity batch.
Rules:
- quality_class ∈ substantive | transactional | digest | noise
- derive work_type from quality_class plus activities.type (gmail_thread, notion_meeting, calendar_event, …)
- substantive + gmail_thread => substantive_email; substantive + notion_meeting => notion_meeting; substantive + calendar_event => calendar_event
- digest stays digest; noise on gmail_thread => noise work_type noise; transactional => work_type null unless mapping says otherwise
- Return ONLY JSON array ordered like user message (objects with activity_id, quality_class, work_type|null, classifier_confidence, rationale).
No markdown fences.
`;

export function bundledRoutineSkillOrNull(slug: string): string | null {
  if (slug === "cb-activity-process") return CB_ACTIVITY_PROCESS_BUNDLED_SKILL;
  if (slug === "cb-activity-classifier") return CB_ACTIVITY_CLASSIFIER_BUNDLED_SKILL;
  return null;
}
