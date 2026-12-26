/**
 * Skills registry helpers for Cockpit /settings/knowledge.
 * Targets public.skills + public.skill_families (migration 20260811032000).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export const COCKPIT_BUILDER_RUNTIME_ID =
  "00000000-0000-4000-a000-e7ec3722dc72";

export const SKILL_DOMAINS = ["cb", "ld", "shared", "platform"] as const;
export type SkillDomain = (typeof SKILL_DOMAINS)[number];

export const SKILL_KINDS = [
  "skill",
  "rule",
  "command",
  "agent",
  "workflow",
] as const;
export type SkillKind = (typeof SKILL_KINDS)[number];

export const SKILL_STATUSES = [
  "active",
  "draft",
  "deprecated",
  "abandoned",
] as const;
export type SkillStatus = (typeof SKILL_STATUSES)[number];

export const FAMILY_STATUSES = ["active", "deprecated"] as const;
export type FamilyStatus = (typeof FAMILY_STATUSES)[number];

export type SkillFamily = {
  id: string;
  slug: string;
  title: string;
  domain: SkillDomain;
  sort: number;
  status: FamilyStatus;
  owner_user_id: string | null;
  created_at: string;
  updated_at: string;
};

export type Skill = {
  id: string;
  owner_user_id: string | null;
  kind: SkillKind;
  slug: string;
  title: string;
  summary: string;
  body_md: string;
  domain: SkillDomain;
  family: string;
  parent_id: string | null;
  status: SkillStatus;
  version: string | null;
  version_int: number;
  tags: string[];
  wiki_source_path: string | null;
  content_hash: string | null;
  metadata: Record<string, unknown>;
  related_job_name: string | null;
  action_types: string[];
  scope_patterns: string[];
  priority: number;
  enabled: boolean;
  created_at: string;
  updated_at: string;
};

/** List/browse columns — omit heavy body_md unless detail fetch. */
export const SKILL_LIST_COLUMNS =
  "id, owner_user_id, kind, slug, title, summary, domain, family, parent_id, status, version, version_int, tags, wiki_source_path, metadata, related_job_name, action_types, priority, enabled, created_at, updated_at";

export const SKILL_DETAIL_COLUMNS = `${SKILL_LIST_COLUMNS}, body_md, content_hash, scope_patterns`;

export const FAMILY_COLUMNS =
  "id, slug, title, domain, sort, status, owner_user_id, created_at, updated_at";

export function slugify(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/['"]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

export function isSkillDomain(v: string): v is SkillDomain {
  return (SKILL_DOMAINS as readonly string[]).includes(v);
}

export function isSkillKind(v: string): v is SkillKind {
  return (SKILL_KINDS as readonly string[]).includes(v);
}

export function isSkillStatus(v: string): v is SkillStatus {
  return (SKILL_STATUSES as readonly string[]).includes(v);
}

export function isFamilyStatus(v: string): v is FamilyStatus {
  return (FAMILY_STATUSES as readonly string[]).includes(v);
}

export function wikiSourcePathForSkill(slug: string): string {
  return `(internal agent config)${slug}/SKILL.md`;
}

export function githubBlobUrl(wikiSourcePath: string): string {
  const path = wikiSourcePath.replace(/^\//, "");
  return `https://github.com/your-org/your-repo/blob/main/${path}`;
}

/** PostgREST / Postgres signals that skills registry tables are not applied yet. */
export function isSkillsSchemaMissing(error: unknown): boolean {
  const msg =
    typeof error === "string"
      ? error
      : error && typeof error === "object" && "message" in error
        ? String((error as { message?: unknown }).message ?? "")
        : error instanceof Error
          ? error.message
          : String(error ?? "");
  const lower = msg.toLowerCase();
  return (
    lower.includes("schema cache") ||
    lower.includes("does not exist") ||
    lower.includes("could not find the table") ||
    (/\bskills\b/.test(lower) && lower.includes("not find")) ||
    (lower.includes("skill_families") &&
      (lower.includes("not find") || lower.includes("undefined")))
  );
}

export const SKILLS_SCHEMA_MISSING_MSG =
  "Skills registry tables are not available yet (public.skills / public.skill_families). Apply migration 20260811032000_skills_registry_cutover via merge to main, then retry.";

export type CreateTaskHandoffInput = {
  skillId: string;
  slug: string;
  title: string;
  summary: string;
  domain: SkillDomain;
  family: string;
  kind: SkillKind;
  wikiSourcePath: string;
  /** true = new file; false = edit existing */
  mode: "create" | "edit";
};

/**
 * Builder handoff text. Skill-registry tasks are the carve-out that REQUIRES
 * GitHub label `routine` (auto-merge on green CI) even though generic
 * cockpit-builder-drain usually forbids that label for feature work.
 */
export function buildCreateTaskDescription(input: CreateTaskHandoffInput): string {
  const modeVerb =
    input.mode === "create"
      ? "Create a new skill file"
      : "Edit the existing skill file";
  return [
    `${modeVerb} for the skills registry and open a ready PR.`,
    "",
    "## Hard requirements (do not skip)",
    "",
    "1. **GitHub label: `routine`** — add label `routine` on the PR (ready, not draft).",
    "   Skill-registry PRs auto-merge on green CI (merge commit, never squash).",
    "   This is the carve-out from the usual cockpit-builder-drain ban on `routine`.",
    "2. **Stamp `metadata.id`** in YAML frontmatter exactly as:",
    `   \`id: "${input.skillId}"\``,
    "   The DB row id is the stable identity; path/slug may change later — id never does.",
    "3. **Write path** (reserved):",
    `   \`${input.wikiSourcePath}\``,
    "",
    "## Skill fields",
    "",
    `- **id:** ${input.skillId}`,
    `- **kind:** ${input.kind}`,
    `- **slug:** ${input.slug}`,
    `- **title:** ${input.title}`,
    `- **summary / description:** ${input.summary || "(fill a one-line description)"}`,
    `- **domain:** ${input.domain}`,
    `- **family:** ${input.family}`,
    `- **status:** draft (until content is ready; sync will flip active on merge when frontmatter says so)`,
    "",
    "## Frontmatter template",
    "",
    "```yaml",
    "---",
    `name: ${input.slug}`,
    "description: >",
    `  ${input.summary || input.title}`,
    "metadata:",
    `  id: "${input.skillId}"`,
    `  kind: ${input.kind}`,
    `  domain: ${input.domain}`,
    `  family: ${input.family}`,
    "  status: draft",
    "---",
    "```",
    "",
    "## Acceptance",
    "",
    `- File exists at \`${input.wikiSourcePath}\``,
    `- Frontmatter \`metadata.id\` === \`${input.skillId}\``,
    "- Valid skill frontmatter (name + description + metadata block)",
    "- PR is **ready** (not draft) and labeled **`routine`**",
    "- Do not squash; leave as a normal PR for auto-merge-routine",
  ].join("\n");
}

export function buildSkillTaskTitle(
  mode: "create" | "edit",
  slug: string,
): string {
  return mode === "create"
    ? `skills-registry: create ${slug}`
    : `skills-registry: edit ${slug}`;
}

/**
 * Prefer a project bound to Cockpit Builder with instant dispatch.
 * Falls back to explicit projectId; otherwise returns a clear error.
 */
export async function resolveBuilderProjectId(
  sb: SupabaseClient,
  projectIdFromBody?: string | null,
): Promise<{ projectId: string | null; error?: string }> {
  const explicit = projectIdFromBody?.trim() || null;
  if (explicit) return { projectId: explicit };

  const { data, error } = await sb
    .from("projects")
    .select("id")
    .eq("default_runtime_id", COCKPIT_BUILDER_RUNTIME_ID)
    .eq("dispatch_mode", "instant")
    .limit(1)
    .maybeSingle();

  if (error || !data?.id) {
    return {
      projectId: null,
      error:
        "No project with default_runtime_id=Cockpit Builder and dispatch_mode=instant. Pass projectId in the request body.",
    };
  }
  return { projectId: data.id as string };
}
