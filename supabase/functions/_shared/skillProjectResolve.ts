/**
 * Resolve optional skills.project_id from a project slug or explicit uuid.
 * Unknown slug → null (caller WARNs). Never fabricates a binding.
 *
 * Deno/Edge helper — Node sync uses scripts/lib/resolve-skill-project.mjs.
 */

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type SkillProjectResolveResult = {
  project_id: string | null;
  warning: string | null;
};

export async function resolveSkillProjectBinding(
  // deno-lint-ignore no-explicit-any
  sb: any,
  opts: { project?: string | null; project_id?: string | null },
): Promise<SkillProjectResolveResult> {
  const rawId =
    opts.project_id != null && String(opts.project_id).trim() !== ""
      ? String(opts.project_id).trim()
      : null;
  const rawSlug =
    opts.project != null && String(opts.project).trim() !== ""
      ? String(opts.project).trim()
      : null;

  if (rawId) {
    if (!UUID_RE.test(rawId)) {
      return {
        project_id: null,
        warning: `skills.project_id: invalid uuid "${rawId}" — leaving null (no fabricate)`,
      };
    }
    // Verify the desk exists; missing uuid must not invent a dangling FK.
    const { data, error } = await sb
      .from("projects")
      .select("id")
      .eq("id", rawId)
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (!data?.id) {
      return {
        project_id: null,
        warning: `skills.project_id: unknown id "${rawId}" — leaving null (no fabricate)`,
      };
    }
    return { project_id: data.id as string, warning: null };
  }

  if (!rawSlug) {
    return { project_id: null, warning: null };
  }

  const { data, error } = await sb
    .from("projects")
    .select("id")
    .eq("slug", rawSlug)
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data?.id) {
    return {
      project_id: null,
      warning: `skills.project: unknown slug "${rawSlug}" — leaving null (no fabricate)`,
    };
  }
  return { project_id: data.id as string, warning: null };
}
