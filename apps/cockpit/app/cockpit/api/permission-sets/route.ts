import {
  archivePermissionSet,
  clonePermissionProfile,
  listPatScopeRows,
  listPermissionSets,
  listUserPermissionSets,
  PermissionAdminError,
  upsertPermissionProfile,
  upsertPermissionSet,
} from "@/lib/permissionSets";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

/**
 * The 2026-09-23 hardening migration gates `permission_set_upsert` /
 * `permission_set_archive` on `app_admin_bypass()` (RAISE ERRCODE 42501 for a
 * non-admin session) and makes the `admin` sentinel immutable (upsert/archive/
 * rename of it raises SQLSTATE 22023, a distinct, non-permission error, even
 * for an admin). Only the former is a 403 — statusFor keys on 42501 ONLY (no
 * bare "admin"/"forbidden" keyword match), so the 22023 immutable-sentinel
 * refusal reliably falls through to 500 and is surfaced verbatim by the
 * caller instead of being relabeled as an access-control failure. Kept
 * identical to /permission-sets/admin/route.ts's statusFor so both routes
 * agree on what counts as 403.
 */
function statusFor(e: unknown): number {
  const code = e instanceof PermissionAdminError ? e.code : undefined;
  const msg = e instanceof Error ? e.message : String(e);
  if (
    code === "42501" ||
    /permission denied|insufficient_privilege|not authorized/i.test(msg)
  ) {
    return 403;
  }
  return 500;
}

/** GET /cockpit/api/permission-sets — sets + scopes + user mock flag. */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const includeArchived = url.searchParams.get("archived") === "1";
  try {
    const [sets, scopes, users] = await Promise.all([
      listPermissionSets(auth.sb, includeArchived),
      listPatScopeRows(auth.sb, true),
      listUserPermissionSets(auth.sb),
    ]);
    return jsonOk({
      ok: true,
      sets,
      scopes,
      usersEnabled: users.users_enabled,
      userSetIds: users.set_ids,
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), statusFor(e));
  }
}

type UpsertBody = {
  id?: string;
  slug?: string;
  name?: string;
  description?: string;
  scopes?: string[];
  /** 'profile' = a named bundle of sets (T#######). Default 'set'. */
  kind?: "set" | "profile";
  includeSetIds?: string[];
};

/** POST /cockpit/api/permission-sets — create/update a set, or (kind: "profile") a profile. */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<UpsertBody>(request);
  const slug = body?.slug?.trim() || "";
  const name = body?.name?.trim() || "";
  if (!slug) return jsonErr("slug required");
  if (!name) return jsonErr("name required");
  const scopes = Array.isArray(body?.scopes)
    ? body!.scopes!.filter((s): s is string => typeof s === "string")
    : [];
  if (body?.kind === "profile") {
    // A profile bundles sets and carries no direct scopes: refuse them here as well as in SQL.
    if (scopes.length > 0) return jsonErr("a profile carries no direct scopes; bundle sets instead");
    const includeSetIds = Array.isArray(body?.includeSetIds)
      ? body!.includeSetIds!.filter((s): s is string => typeof s === "string")
      : [];
    try {
      const profile = await upsertPermissionProfile(auth.sb, {
        slug,
        name,
        description: body?.description?.trim() || undefined,
        includeSetIds,
        id: body?.id,
      });
      return jsonOk({ ok: true, set: profile }, { status: body?.id ? 200 : 201 });
    } catch (e) {
      return jsonErr(e instanceof Error ? e.message : String(e), statusFor(e));
    }
  }
  try {
    const set = await upsertPermissionSet(auth.sb, {
      slug,
      name,
      description: body?.description?.trim() || undefined,
      scopes,
      id: body?.id,
    });
    return jsonOk({ ok: true, set }, { status: body?.id ? 200 : 201 });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), statusFor(e));
  }
}

type PatchBody = { id?: string; op?: string; name?: string; slug?: string };

/** PATCH /cockpit/api/permission-sets — archive a set/profile, or clone a profile. */
export async function PATCH(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<PatchBody>(request);
  if (body?.op !== "archive" && body?.op !== "clone") return jsonErr("unknown op");
  const id = body?.id?.trim() || "";
  if (!id) return jsonErr("id required");
  try {
    if (body.op === "clone") {
      const name = body?.name?.trim() || "";
      const slug = body?.slug?.trim() || "";
      if (!name) return jsonErr("name required");
      if (!slug) return jsonErr("slug required");
      const profile = await clonePermissionProfile(auth.sb, id, slug, name);
      return jsonOk({ ok: true, set: profile }, { status: 201 });
    }
    await archivePermissionSet(auth.sb, id);
    return jsonOk({ ok: true });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), statusFor(e));
  }
}
