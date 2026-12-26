import { createTask, promoteTasksAsJoe } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import {
  COCKPIT_BUILDER_RUNTIME_ID,
  SKILL_LIST_COLUMNS,
  SKILLS_SCHEMA_MISSING_MSG,
  buildCreateTaskDescription,
  buildSkillTaskTitle,
  isSkillDomain,
  isSkillKind,
  isSkillStatus,
  isSkillsSchemaMissing,
  resolveBuilderProjectId,
  slugify,
  wikiSourcePathForSkill,
  type Skill,
  type SkillDomain,
  type SkillKind,
} from "@/lib/skills";

/** GET /cockpit/api/skills?family=&domain=&status=&kind=&q= */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const family = url.searchParams.get("family")?.trim() || "";
  const domain = url.searchParams.get("domain")?.trim() || "";
  const status = url.searchParams.get("status")?.trim() || "";
  const kind = url.searchParams.get("kind")?.trim() || "";
  const q = url.searchParams.get("q")?.trim() || "";

  try {
    let query = auth.sb
      .from("skills")
      .select(SKILL_LIST_COLUMNS)
      .order("family", { ascending: true })
      .order("title", { ascending: true });

    if (family) query = query.eq("family", family);
    if (domain) {
      if (!isSkillDomain(domain)) return jsonErr("invalid domain");
      query = query.eq("domain", domain);
    }
    if (status) {
      if (!isSkillStatus(status)) return jsonErr("invalid status");
      query = query.eq("status", status);
    }
    if (kind) {
      if (!isSkillKind(kind)) return jsonErr("invalid kind");
      query = query.eq("kind", kind);
    }
    if (q) {
      const safe = q.replace(/[%_,]/g, "");
      if (safe) {
        query = query.or(
          `title.ilike.%${safe}%,slug.ilike.%${safe}%,summary.ilike.%${safe}%`,
        );
      }
    }

    const { data, error } = await query;
    if (error) {
      if (isSkillsSchemaMissing(error)) {
        return jsonErr(SKILLS_SCHEMA_MISSING_MSG, 503);
      }
      throw new Error(error.message);
    }
    return jsonOk({ ok: true, skills: (data ?? []) as Skill[] });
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
  summary?: string;
  domain?: string;
  family?: string;
  kind?: string;
  /** When true (default), also mint builder task + promote. */
  dispatch?: boolean;
  projectId?: string | null;
};

/** POST /cockpit/api/skills — insert draft; optional create+dispatch. */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<CreateBody>(request);
  const title = body?.title?.trim() || "";
  const rawSlug = body?.slug?.trim() || title;
  const slug = slugify(rawSlug);
  const summary = body?.summary?.trim() || "";
  const domain = (body?.domain?.trim() || "") as SkillDomain;
  const family = body?.family?.trim() || "";
  const kind = (body?.kind?.trim() || "skill") as SkillKind;
  const shouldDispatch = body?.dispatch !== false;

  if (!slug) return jsonErr("slug required");
  if (!title) return jsonErr("title required");
  if (!isSkillDomain(domain)) {
    return jsonErr("domain must be cb|ld|shared|platform");
  }
  if (!family) return jsonErr("family required");
  if (!isSkillKind(kind)) return jsonErr("invalid kind");

  const id = crypto.randomUUID();
  const wiki_source_path = wikiSourcePathForSkill(slug);

  try {
    const { data, error } = await auth.sb
      .from("skills")
      .insert({
        id,
        owner_user_id: auth.user.id,
        kind,
        slug,
        title,
        summary: summary || title,
        body_md: "",
        domain,
        family,
        wiki_source_path,
        status: "draft",
        enabled: false,
        metadata: {
          id,
          created_via: "cockpit.knowledge",
        },
      })
      .select(SKILL_LIST_COLUMNS)
      .single();

    if (error) {
      if (isSkillsSchemaMissing(error)) {
        return jsonErr(SKILLS_SCHEMA_MISSING_MSG, 503);
      }
      return jsonErr(error.message, 400);
    }

    const skill = data as Skill;
    if (!shouldDispatch) {
      return jsonOk({ ok: true, skill, dispatched: false }, { status: 201 });
    }

    const resolved = await resolveBuilderProjectId(auth.sb, body?.projectId);
    if (!resolved.projectId) {
      return jsonOk(
        {
          ok: true,
          skill,
          dispatched: false,
          dispatchError: resolved.error,
        },
        { status: 201 },
      );
    }

    const task = await createTask(auth.sb, {
      title: buildSkillTaskTitle("create", slug),
      description: buildCreateTaskDescription({
        skillId: skill.id,
        slug: skill.slug,
        title: skill.title,
        summary: skill.summary,
        domain: skill.domain,
        family: skill.family,
        kind: skill.kind,
        wikiSourcePath: skill.wiki_source_path || wiki_source_path,
        mode: "create",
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
      `Skill create dispatched from /settings/knowledge (${skill.slug})`,
    );

    return jsonOk(
      {
        ok: true,
        skill,
        dispatched: true,
        task,
        approvalId: promote.approvalId,
        projectId: resolved.projectId,
      },
      { status: 201 },
    );
  } catch (e) {
    if (isSkillsSchemaMissing(e)) {
      return jsonErr(SKILLS_SCHEMA_MISSING_MSG, 503);
    }
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
