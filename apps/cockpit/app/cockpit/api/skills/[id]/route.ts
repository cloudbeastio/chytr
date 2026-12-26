import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import {
  SKILL_DETAIL_COLUMNS,
  SKILL_LIST_COLUMNS,
  SKILLS_SCHEMA_MISSING_MSG,
  isSkillStatus,
  isSkillsSchemaMissing,
  type Skill,
} from "@/lib/skills";

/** GET /cockpit/api/skills/:id — full skill including body_md. */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!id?.trim()) return jsonErr("id required");

  try {
    const { data, error } = await auth.sb
      .from("skills")
      .select(SKILL_DETAIL_COLUMNS)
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
    return jsonOk({ ok: true, skill: data as Skill });
  } catch (e) {
    if (isSkillsSchemaMissing(e)) {
      return jsonErr(SKILLS_SCHEMA_MISSING_MSG, 503);
    }
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

type PatchBody = {
  family?: string;
  status?: string;
  title?: string;
  summary?: string;
};

/**
 * PATCH /cockpit/api/skills/:id — admin browse edits for taxonomy fields
 * that do not require a git write (family / status / title / summary).
 */
export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!id?.trim()) return jsonErr("id required");
  const body = await readJson<PatchBody>(request);
  if (!body) return jsonErr("body required");

  const patch: Record<string, unknown> = {};
  if (body.family !== undefined) {
    const family = body.family.trim();
    if (!family) return jsonErr("family cannot be empty");
    patch.family = family;
  }
  if (body.status !== undefined) {
    const status = body.status.trim();
    if (!isSkillStatus(status)) {
      return jsonErr("status must be active|draft|deprecated|abandoned");
    }
    patch.status = status;
  }
  if (body.title !== undefined) {
    const title = body.title.trim();
    if (!title) return jsonErr("title cannot be empty");
    patch.title = title;
  }
  if (body.summary !== undefined) {
    patch.summary = body.summary.trim();
  }

  if (Object.keys(patch).length === 0) {
    return jsonErr("no fields to update (family|status|title|summary)");
  }

  try {
    const { data, error } = await auth.sb
      .from("skills")
      .update(patch)
      .eq("id", id.trim())
      .select(SKILL_LIST_COLUMNS)
      .single();

    if (error) {
      if (isSkillsSchemaMissing(error)) {
        return jsonErr(SKILLS_SCHEMA_MISSING_MSG, 503);
      }
      return jsonErr(error.message, 400);
    }
    return jsonOk({ ok: true, skill: data as Skill });
  } catch (e) {
    if (isSkillsSchemaMissing(e)) {
      return jsonErr(SKILLS_SCHEMA_MISSING_MSG, 503);
    }
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
