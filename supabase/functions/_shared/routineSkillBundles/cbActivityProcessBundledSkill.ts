/**
 * Fallback SKILL text when GitHub cb-routines has no skills/cb-activity-process/SKILL.md.
 * Keep aligned with `activityProcessExecutor` + `cb-activity-process/index.ts`.
 */
export const CB_ACTIVITY_PROCESS_BUNDLED_SKILL = `# Routine: cb-activity-process (Stage 2 CRM actions)

Read the inbound activity JSON from the DATA block. Decide safe CRM edits.

Return **ONLY** JSON (no prose, no fences). Allowed top-level keys:
- summary — short operational note string
- metadata_patch — object merged shallow into activities.metadata (omit or {} if none)
- merge_proposals — array; each element has proposed_canonical (string), source_entity_ids (uuid[] MIN 2), reasoning, optional confidence/confidence_score
- scorecard_actions — array; structured actions for contacts | accounts rows only (fields like record_table, record_id, action, field …)
- mention_adds_allowed — array for auto-link mentions; exact email or deterministic calendar linkage only; objects need entity_id (uuid search_entities), entity_type (contact|account|deal|project), evidence/evidence_excerpt optional, confidence optional 0–1

Strict linkage:
- Duplicate mention inserts are rejected server-side — still list items if logically present; executor idempotently skips duplicates.
- merge_proposals: only when ambiguous or multi-ID merge is justified; pairwise entity IDs must resolve in search_entities.
- scorecard_actions: approvals are idempotent keyed by hashed snapshot — repeats should be avoided but empty arrays OK on no-op reruns.

If nothing applies, emit empty arrays and minimal summary "no actionable stage2 deltas".`;
