import { createTask, promoteTasksAsJoe } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import {
  COCKPIT_BUILDER_RUNTIME_ID,
  SKILL_LIST_COLUMNS,
  SKILLS_SCHEMA_MISSING_MSG,
  buildCreateTaskDescription,
  buildSkillTaskTitle,
  isSkillsSchemaMissing,
  resolveBuilderProjectId,
  wikiSourcePathForSkill,
  type Skill,
} from "@/lib/skills";

type Body = { projectId?: string | null };

/**
 * POST /cockpit/api/skills/:id/dispatch — Start-run pattern:
 * task_create (assignee=Cockpit Builder, link skill) → promoteTasksAsJoe.
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!id?.trim()) return jsonErr("id required");
  const body = (await readJson<Body>(request)) || {};

  try {
    const { data, error } = await auth.sb
      .from("skills")
      .select(SKILL_LIST_COLUMNS)
      .eq("id", id.trim())
      .limit(1)
      .maybeSingle();

    if (error) {
      if (isSkillsSchemaMissing(error)) {
        return jsonErr(SKILLS_SCHEMA_MISSING_MSG, 503);
      }
      throw new Error(error.message);
    }
    if (!data) return jsonErr("skill not found", 404);
    const skill = data as Skill;

    const resolved = await resolveBuilderProjectId(auth.sb, body.projectId);
    if (!resolved.projectId) {
      return jsonErr(
        resolved.error ||
          "projectId required — no instant Cockpit Builder project found",
        400,
      );
    }

    const path =
      skill.wiki_source_path || wikiSourcePathForSkill(skill.slug);
    // Drafts without a synced body are create handoffs; otherwise edit.
    const mode = skill.status === "draft" ? "create" : "edit";

    const task = await createTask(auth.sb, {
      title: buildSkillTaskTitle(mode, skill.slug),
      description: buildCreateTaskDescription({
        skillId: skill.id,
        slug: skill.slug,
        title: skill.title,
        summary: skill.summary,
        domain: skill.domain,
        family: skill.family,
        kind: skill.kind,
        wikiSourcePath: path,
        mode,
      }),
      assigneeType: "agent_runtime",
      assigneeId: COCKPIT_BUILDER_RUNTIME_ID,
      domain: "shared",
      projectId: resolved.projectId,
      priority: 2,
      humanApprovalToClose: true,
      links: [{ link_type: "skill", link_id: skill.id }],
    });

    const promote = await promoteTasksAsJoe(
      auth.sb,
      [task.id],
      "shared",
      `Skill ${mode} dispatched from /settings/knowledge (${skill.slug})`,
    );

    return jsonOk({
      ok: true,
      skill,
      task,
      approvalId: promote.approvalId,
      projectId: resolved.projectId,
    });
  } catch (e) {
    if (isSkillsSchemaMissing(e)) {
      return jsonErr(SKILLS_SCHEMA_MISSING_MSG, 503);
    }
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
