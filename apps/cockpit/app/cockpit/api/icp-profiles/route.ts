import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

/**
 * GET/POST /cockpit/api/icp-profiles — Marketing → ICP (Task 7b, T#######;
 * made editable + version-aware for T####### Phase 2 item 9).
 *
 * GET (default): active ICP profiles only, one row per slug — the versioned
 * board (`icp_profiles` now carries slug/version/status/… as of Phase 1,
 * (earlier migration)). `?slug=<slug>&history=1` returns that
 * slug's full version history (draft/active/retired), newest version first.
 *
 * POST: propose a new draft version — same effect as the MCP `icp_propose_version`
 * tool (supabase/functions/mcp/icpTools.ts), reimplemented here against the
 * session-scoped client (`auth.sb`, RLS-gated) rather than calling the edge
 * function, so Cockpit's own auth cookie is the only credential involved (no
 * PAT minted for the browser). Inserts a status=draft row and mints a pending
 * `approvals` row whose on_approve activates it — never activates inline
 * (draft-and-hold, same discipline as every other agent mutation in this repo).
 */
export type IcpProfileListItem = {
  id: string;
  name: string | null;
  slug: string | null;
  version: number | null;
  status: string | null;
  is_default: boolean | null;
  criteria: Record<string, unknown> | null;
  profile_owner: string | null;
  review_due: string | null;
  effective_from: string | null;
  activated_at: string | null;
  supersedes_id: string | null;
  updated_at: string | null;
};

const SELECT_COLS =
  "id,name,slug,version,status,is_default,criteria,profile_owner,review_due,effective_from,activated_at,supersedes_id,updated_at";

function toItem(row: Record<string, unknown>): IcpProfileListItem {
  return {
    id: String(row.id),
    name: typeof row.name === "string" ? row.name : null,
    slug: typeof row.slug === "string" ? row.slug : null,
    version: typeof row.version === "number" ? row.version : null,
    status: typeof row.status === "string" ? row.status : null,
    is_default: typeof row.is_default === "boolean" ? row.is_default : null,
    criteria:
      row.criteria && typeof row.criteria === "object"
        ? (row.criteria as Record<string, unknown>)
        : null,
    profile_owner: typeof row.profile_owner === "string" ? row.profile_owner : null,
    review_due: typeof row.review_due === "string" ? row.review_due : null,
    effective_from: typeof row.effective_from === "string" ? row.effective_from : null,
    activated_at: typeof row.activated_at === "string" ? row.activated_at : null,
    supersedes_id: typeof row.supersedes_id === "string" ? row.supersedes_id : null,
    updated_at: typeof row.updated_at === "string" ? row.updated_at : null,
  };
}

export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const slug = (url.searchParams.get("slug") || "").trim();
  const history = url.searchParams.get("history") === "1";

  if (slug && history) {
    const { data, error } = await auth.sb
      .from("icp_profiles")
      .select(SELECT_COLS)
      .eq("slug", slug)
      .order("version", { ascending: false });
    if (error) return jsonErr(error.message, 500);
    const items = (data || []).map((r) => toItem(r as Record<string, unknown>));
    return jsonOk({ ok: true, slug, items, total: items.length });
  }

  const { data, error } = await auth.sb
    .from("icp_profiles")
    .select(SELECT_COLS)
    .eq("status", "active")
    .order("name", { ascending: true });
  if (error) return jsonErr(error.message, 500);

  const items = (data || []).map((r) => toItem(r as Record<string, unknown>));
  return jsonOk({ ok: true, items, total: items.length });
}

type ProposeBody = {
  slug?: string;
  name?: string;
  criteria?: Record<string, unknown>;
  profile_owner?: string;
  review_due?: string;
  summary?: string;
};

export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const body = await readJson<ProposeBody>(request);
  const slug = (body?.slug || "").trim().toLowerCase();
  if (!slug) return jsonErr("slug is required", 400);
  if (!body?.criteria || typeof body.criteria !== "object" || Array.isArray(body.criteria)) {
    return jsonErr("criteria must be a non-empty object", 400);
  }

  const { data: existing, error: exErr } = await auth.sb
    .from("icp_profiles")
    .select("id, version, status, name")
    .eq("slug", slug)
    .order("version", { ascending: false });
  if (exErr) return jsonErr(exErr.message, 500);

  const name = (body?.name || "").trim() || (existing?.[0]?.name as string | undefined);
  if (!name) return jsonErr("name is required for a new slug", 400);

  const currentActive = (existing ?? []).find((r) => r.status === "active");
  const nextVersion = (existing ?? []).reduce((m, r) => Math.max(m, Number(r.version ?? 0)), 0) + 1;

  const { data: draft, error: insErr } = await auth.sb
    .from("icp_profiles")
    .insert({
      owner_user_id: auth.user.id,
      name,
      slug,
      version: nextVersion,
      status: "draft",
      criteria: body.criteria,
      profile_owner: (body.profile_owner || "").trim() || null,
      review_due: (body.review_due || "").trim() || null,
      supersedes_id: currentActive?.id ?? null,
    })
    .select("id, slug, version, status, name, created_at")
    .single();
  if (insErr) return jsonErr(insErr.message, 500);

  const { data: approval, error: apprErr } = await auth.sb
    .from("approvals")
    .insert({
      item_type: "icp_profile_activate",
      item_id: draft.id,
      item_snapshot: draft,
      requested_by: "cockpit:icp-profiles",
      assigned_to: auth.user.id,
      status: "pending",
      title: `Activate ICP "${name}" v${nextVersion} (${slug})`,
      summary:
        (body.summary || "").trim() ||
        (currentActive
          ? `New version of an existing ICP — activating retires v${currentActive.version} (currently active).`
          : "New ICP profile — first version."),
      on_approve: { kind: "row_status", table: "icp_profiles", id: draft.id, from: "draft", to: "active" },
    })
    .select("id")
    .single();
  if (apprErr) return jsonErr(apprErr.message, 500);

  return jsonOk({
    ok: true,
    icp_profile: draft,
    approval_id: approval.id,
    supersedes: currentActive ? { id: currentActive.id, version: currentActive.version } : null,
  });
}
