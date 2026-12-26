import {
  getPermissionAdminOverview,
  grantPermissionSetToUser,
  PermissionAdminError,
  revokePermissionSetFromUser,
} from "@/lib/permissionSets";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

/**
 * User grants + effective-scopes admin (2026-09-23 permission-profiles design,
 * Phase 3). Session-JWT route over permission_admin_overview /
 * permission_admin_grant / permission_admin_revoke — all three gated
 * server-side to app-session admins (app_admin_bypass()), same pattern as
 * /cockpit/api/ops/jobs: the RPC owns the gate, this route just relays its
 * error as a 403 (mirrors ops/jobs's "admin only" -> 403 mapping).
 *
 * statusFor keys on SQLSTATE 42501 (or its message fragments) ONLY — never a
 * bare "admin" keyword. `permission_admin_grant`/`_revoke` messages routinely
 * say "admin" for reasons that are NOT access-control: the owner-revoke
 * lockout guard ("cannot revoke admin from the owner") and a set-not-found/
 * archived refusal both raise 22023 (a business-rule refusal, not a
 * permission one — same SQLSTATE the hardening migration now uses for the
 * immutable-`admin`-sentinel refusal in the legacy route below). A loose
 * `/admin/i` match would mislabel every one of those as "Admin access
 * required", which is wrong. Kept identical to the legacy route's statusFor
 * (see permission-sets/route.ts) so the two agree on what counts as 403.
 */
function statusFor(e: unknown): number {
  const code = e instanceof PermissionAdminError ? e.code : undefined;
  const msg = e instanceof Error ? e.message : String(e);
  if (code === "42501" || /permission denied|insufficient_privilege|not authorized/i.test(msg)) {
    return 403;
  }
  return 400;
}

/** GET /cockpit/api/permission-sets/admin — all users, their grants, effective scopes + sets catalog. */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const overview = await getPermissionAdminOverview(auth.sb);
    return jsonOk({ ok: true, ...overview });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), statusFor(e));
  }
}

type AdminBody = { op?: "grant" | "revoke"; userId?: string; setId?: string };

/** POST /cockpit/api/permission-sets/admin — { op: "grant"|"revoke", userId, setId }. */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<AdminBody>(request);
  const userId = body?.userId?.trim() || "";
  const setId = body?.setId?.trim() || "";
  if (!userId) return jsonErr("userId required");
  if (!setId) return jsonErr("setId required");
  if (body?.op !== "grant" && body?.op !== "revoke") return jsonErr("unknown op");
  try {
    if (body.op === "grant") {
      await grantPermissionSetToUser(auth.sb, userId, setId);
    } else {
      await revokePermissionSetFromUser(auth.sb, userId, setId);
    }
    const overview = await getPermissionAdminOverview(auth.sb);
    return jsonOk({ ok: true, ...overview });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), statusFor(e));
  }
}
