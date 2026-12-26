import { getPermissionAdminAudit, PermissionAdminError } from "@/lib/permissionSets";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/** GET /cockpit/api/permission-sets/admin/audit?userId= — grant/revoke + invite trail (T#######).
 *  Gate lives in permission_admin_audit (app_admin_bypass); 403 on 42501 only. */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const userId = new URL(request.url).searchParams.get("userId")?.trim() || "";
  if (!userId) return jsonErr("userId required");
  try {
    return jsonOk({ ok: true, ...(await getPermissionAdminAudit(auth.sb, userId)) });
  } catch (e) {
    const code = e instanceof PermissionAdminError ? e.code : undefined;
    return jsonErr(e instanceof Error ? e.message : String(e), code === "42501" ? 403 : 400);
  }
}
