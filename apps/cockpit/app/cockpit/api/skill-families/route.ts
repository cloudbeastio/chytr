import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import {
  FAMILY_COLUMNS,
  SKILLS_SCHEMA_MISSING_MSG,
  isFamilyStatus,
  isSkillDomain,
  isSkillsSchemaMissing,
  slugify,
  type SkillDomain,
  type SkillFamily,
} from "@/lib/skills";

/** GET /cockpit/api/skill-families — list families (sort asc). */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  try {
    const { data, error } = await auth.sb
      .from("skill_families")
      .select(FAMILY_COLUMNS)
      .order("sort", { ascending: true })
      .order("title", { ascending: true });

    if (error) {
      if (isSkillsSchemaMissing(error)) {
        return jsonErr(SKILLS_SCHEMA_MISSING_MSG, 503);
      }
      throw new Error(error.message);
    }
    return jsonOk({ ok: true, families: (data ?? []) as SkillFamily[] });
  } catch (e) {
    if (isSkillsSchemaMissing(e)) {
      return jsonErr(SKILLS_SCHEMA_MISSING_MSG, 503);
    }
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

type CreateBody = {
  slug?: string;
  title?: string;
  domain?: string;
  sort?: number;
  status?: string;
};

/** POST /cockpit/api/skill-families — create family (admin). */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<CreateBody>(request);
  const title = body?.title?.trim() || "";
  const slug = slugify(body?.slug?.trim() || title);
  const domain = (body?.domain?.trim() || "") as SkillDomain;
  const sort =
    typeof body?.sort === "number" && Number.isFinite(body.sort)
      ? Math.trunc(body.sort)
      : 100;
  const status = (body?.status?.trim() || "active") as string;

  if (!slug) return jsonErr("slug required");
  if (!title) return jsonErr("title required");
  if (!isSkillDomain(domain)) {
    return jsonErr("domain must be cb|ld|shared|platform");
  }
  if (!isFamilyStatus(status)) {
    return jsonErr("status must be active|deprecated");
  }

  try {
    const { data, error } = await auth.sb
      .from("skill_families")
      .insert({
        slug,
        title,
        domain,
        sort,
        status,
        owner_user_id: auth.user.id,
      })
      .select(FAMILY_COLUMNS)
      .single();

    if (error) {
      if (isSkillsSchemaMissing(error)) {
        return jsonErr(SKILLS_SCHEMA_MISSING_MSG, 503);
      }
      return jsonErr(error.message, 400);
    }
    return jsonOk({ ok: true, family: data as SkillFamily }, { status: 201 });
  } catch (e) {
    if (isSkillsSchemaMissing(e)) {
      return jsonErr(SKILLS_SCHEMA_MISSING_MSG, 503);
    }
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

type PatchBody = {
  id?: string;
  title?: string;
  domain?: string;
  sort?: number;
  status?: string;
};

/**
 * PATCH /cockpit/api/skill-families?id=… — edit sort/title/status/domain.
 * Id may also be supplied in the JSON body.
 */
export async function PATCH(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const body = await readJson<PatchBody>(request);
  const id = (url.searchParams.get("id") || body?.id || "").trim();
  if (!id) return jsonErr("id required (query ?id= or body.id)");

  const patch: Record<string, unknown> = {};
  if (body?.title !== undefined) {
    const title = body.title.trim();
    if (!title) return jsonErr("title cannot be empty");
    patch.title = title;
  }
  if (body?.domain !== undefined) {
    const domain = body.domain.trim();
    if (!isSkillDomain(domain)) {
      return jsonErr("domain must be cb|ld|shared|platform");
    }
    patch.domain = domain;
  }
  if (body?.sort !== undefined) {
    if (typeof body.sort !== "number" || !Number.isFinite(body.sort)) {
      return jsonErr("sort must be a number");
    }
    patch.sort = Math.trunc(body.sort);
  }
  if (body?.status !== undefined) {
    const status = body.status.trim();
    if (!isFamilyStatus(status)) {
      return jsonErr("status must be active|deprecated");
    }
    patch.status = status;
  }

  if (Object.keys(patch).length === 0) {
    return jsonErr("no fields to update (title|domain|sort|status)");
  }

  try {
    const { data, error } = await auth.sb
      .from("skill_families")
      .update(patch)
      .eq("id", id)
      .select(FAMILY_COLUMNS)
      .single();

    if (error) {
      if (isSkillsSchemaMissing(error)) {
        return jsonErr(SKILLS_SCHEMA_MISSING_MSG, 503);
      }
      return jsonErr(error.message, 400);
    }
    return jsonOk({ ok: true, family: data as SkillFamily });
  } catch (e) {
    if (isSkillsSchemaMissing(e)) {
      return jsonErr(SKILLS_SCHEMA_MISSING_MSG, 503);
    }
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
